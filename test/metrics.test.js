'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decodeGenMetadata, decodeCheckpointStep } = require('../lib/metrics/decode');
const { createSessionState, applyRecord, toSnapshot } = require('../lib/metrics/compute');
const { MetricsSource, isSqliteAvailable, extractCascadeId } = require('../lib/metrics');

// 最小 Protobuf 编码器（仅用于构造测试数据）
function encodeVarint(value) {
    const bytes = [];
    let v = BigInt(value);
    while (v >= 0x80n) {
        bytes.push(Number((v & 0x7fn) | 0x80n));
        v >>= 7n;
    }
    bytes.push(Number(v));
    return Buffer.from(bytes);
}

function pbVarint(fieldNo, val) {
    return Buffer.concat([encodeVarint((fieldNo << 3) | 0), encodeVarint(val)]);
}

function pbBytes(fieldNo, buf) {
    const payload = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8');
    return Buffer.concat([encodeVarint((fieldNo << 3) | 2), encodeVarint(payload.length), payload]);
}

function buildGenMetadataBlob({
    model = 'gemini-2.5-pro',
    inputTokens = 1000,
    outputTokens = 300,
    cacheWriteTokens = 200,
    cacheReadTokens = 800,
    thinkingTokens = 100,
    responseTokens = 200,
    contextUsed = 5000,
    contextLimit = 1_000_000,
    ttftSec = 1,
    ttftNanos = 200_000_000,
    streamSec = 4,
    streamNanos = 0,
    stepIndices = [5, 8],
    includeThinking = true,
    includeResponse = true
} = {}) {
    const usageParts = [
        pbBytes(1, model),
        pbVarint(2, inputTokens),
        pbVarint(3, outputTokens),
        pbVarint(4, cacheWriteTokens),
        pbVarint(5, cacheReadTokens)
    ];
    if (includeThinking) usageParts.push(pbVarint(9, thinkingTokens));
    if (includeResponse) usageParts.push(pbVarint(10, responseTokens));

    const ctxWin = Buffer.concat([pbVarint(1, contextUsed), pbVarint(4, contextLimit)]);
    const reqInfo = pbBytes(10, ctxWin);
    const ttft = Buffer.concat([pbVarint(1, ttftSec), pbVarint(2, ttftNanos)]);
    const streaming = Buffer.concat([pbVarint(1, streamSec), pbVarint(2, streamNanos)]);

    const chatMeta = Buffer.concat([
        pbVarint(3, 42),
        pbBytes(4, Buffer.concat(usageParts)),
        pbBytes(9, reqInfo),
        pbBytes(11, ttft),
        pbBytes(12, streaming)
    ]);

    const packedSteps = Buffer.concat(stepIndices.map(encodeVarint));
    return Buffer.concat([
        pbBytes(1, chatMeta),
        pbBytes(2, packedSteps)
    ]);
}

describe('lib/metrics decode & compute', () => {
    it('extracts cascadeId from path and query URLs', () => {
        const id = '12345678-1234-5678-9abc-1234567890ab';
        assert.equal(extractCascadeId(`https://127.0.0.1:4321/c/${id}`), id);
        assert.equal(extractCascadeId(`https://127.0.0.1:4321/?conversationId=${id.toUpperCase()}`), id);
        assert.equal(extractCascadeId('https://127.0.0.1:4321/home'), null);
    });

    it('decodes valid gen_metadata including long thinking durations (> 600s)', () => {
        const blob = buildGenMetadataBlob({ ttftSec: 900, ttftNanos: 0, streamSec: 1200, streamNanos: 500_000_000 });
        const rec = decodeGenMetadata(blob);
        assert.equal(rec.incompatible, false);
        assert.equal(rec.model, 'gemini-2.5-pro');
        assert.equal(rec.usage.thinkingTokens, 100);
        assert.equal(rec.usage.responseTokens, 200);
        assert.equal(rec.contextUsed, 5000);
        assert.equal(rec.contextLimit, 1_000_000);
        assert.equal(rec.ttftMs, 900_000);
        assert.equal(rec.streamingMs, 1_200_500);
        assert.equal(rec.maxStepIdx, 8);
    });

    it('tolerates outputTokens differing from thinking + response without flagging incompatible', () => {
        const blob = buildGenMetadataBlob({ outputTokens: 350, thinkingTokens: 100, responseTokens: 200 });
        const rec = decodeGenMetadata(blob);
        assert.equal(rec.incompatible, false);
        assert.equal(rec.usage.outputTokens, 350);
        assert.equal(rec.usage.thinkingTokens, 100);
        assert.equal(rec.usage.responseTokens, 200);
    });

    it('flags out-of-range context limit or truncated protobuf as incompatible', () => {
        const badLimit = buildGenMetadataBlob({ contextLimit: 100 });
        assert.equal(decodeGenMetadata(badLimit).incompatible, true);
        assert.equal(decodeGenMetadata(badLimit).reason, 'context_limit_out_of_range');

        const truncated = Buffer.from([0x0a, 0x20, 0x01, 0x02]);
        assert.equal(decodeGenMetadata(truncated).incompatible, true);
    });

    it('decodes checkpoint step metadata and summary byte length', () => {
        const meta = pbBytes(20, pbVarint(3, 17));
        const payload = pbBytes(30, pbBytes(5, 'x'.repeat(2048)));
        const cp = decodeCheckpointStep(meta, payload);
        assert.equal(cp.cpMetaIdx, 17);
        assert.equal(cp.summaryBytes, 2048);
    });

    it('accumulates session metrics accurately', () => {
        const state = createSessionState();
        applyRecord(state, decodeGenMetadata(buildGenMetadataBlob({ outputTokens: 300, responseTokens: 200, streamSec: 2, ttftSec: 1, ttftNanos: 0 })));
        const snap = toSnapshot(state, { cascadeId: 'abc' });
        assert.equal(snap.status, 'ready');
        assert.equal(snap.calls, 1);
        assert.equal(snap.lastCall.tokPerSec, 100);
        assert.equal(snap.lastCall.streamTokPerSec, 100);
        assert.equal(snap.lastCall.cacheHitRate, 800 / 2000);
    });
});

describe('lib/metrics/source MetricsSource', { skip: !isSqliteAvailable() }, () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

    function createConvDb(dbPath) {
        const db = new DatabaseSync(dbPath);
        db.exec(`
            CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
            CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
        `);
        return db;
    }

    it('supports incremental reads, in-place last-row updates, rewind, and prevents untracked leaks', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-metrics-'));
        const cid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
        const otherCid = '11111111-2222-3333-4444-555555555555';
        const dbPath = path.join(tmpDir, `${cid}.db`);
        const otherDbPath = path.join(tmpDir, `${otherCid}.db`);

        const snapshots = [];
        const source = new MetricsSource({
            dir: tmpDir,
            debounceMs: 20,
            pollIntervalMs: 0,
            idleCloseMs: 0,
            onSnapshot: (id, snap) => snapshots.push({ id, snap })
        });
        source.start();

        try {
            // 未追踪任何会话时，目录中其他会话变更不应泄漏进入 source.sessions
            const otherDb = createConvDb(otherDbPath);
            otherDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, buildGenMetadataBlob());
            otherDb.close();
            await new Promise((r) => setTimeout(r, 80));
            assert.equal(source.sessions.has(otherCid), false);

            // 追踪尚未落盘的会话应推送 waiting
            const waitingSnap = source.track(cid);
            assert.equal(waitingSnap.status, 'waiting');
            assert.equal(snapshots.at(-1).snap.status, 'waiting');

            // 首次写入第 0 条
            const db = createConvDb(dbPath);
            db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, buildGenMetadataBlob({ outputTokens: 100, responseTokens: 100, includeThinking: false }));
            const s1 = source.refresh(cid);
            assert.equal(s1.calls, 1);
            assert.equal(s1.session.outputTokens, 100);

            // 原地更新最后一条（长度改变，如流式完成后补齐字段）：不应重复累加 calls
            const updatedBlob = buildGenMetadataBlob({ outputTokens: 250, responseTokens: 200, thinkingTokens: 50, model: 'gemini-2.5-pro-updated' });
            db.prepare('UPDATE gen_metadata SET data = ? WHERE idx = 0').run(updatedBlob);
            // 强制变动 mtime/size 以触发刷新
            const s2 = source.refresh(cid);
            assert.equal(s2.calls, 1);
            assert.equal(s2.session.outputTokens, 250);

            // 追加第 1 条
            db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, buildGenMetadataBlob({ outputTokens: 150, responseTokens: 150, includeThinking: false }));
            const s3 = source.refresh(cid);
            assert.equal(s3.calls, 2);
            assert.equal(s3.session.outputTokens, 400);

            // 压缩完成检查点（step_type=23, status=3, step idx > lastMaxStepIdx=8）
            db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)')
                .run(20, 23, 3, pbBytes(20, pbVarint(3, 2)), pbBytes(30, pbBytes(5, 'a'.repeat(2048))));
            // 清除文件签名缓存以模拟 WAL 变动后立即读取
            source.sessions.get(cid).fileSig = '';
            const s4 = source.refresh(cid);
            assert.equal(s4.compact.pending, true);
            assert.equal(s4.compact.summaryKb, 2);

            // 回滚 rewind（删除 idx=1）应重置并准确重算
            db.prepare('DELETE FROM gen_metadata WHERE idx = 1').run();
            source.sessions.get(cid).fileSig = '';
            const s5 = source.refresh(cid);
            assert.equal(s5.calls, 1);
            assert.equal(s5.session.outputTokens, 250);

            db.close();
        } finally {
            source.stop();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('treats newly created empty DB without gen_metadata table as waiting without logging errors', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-empty-db-'));
        const cid = '22222222-3333-4444-5555-666666666666';
        const dbPath = path.join(tmpDir, `${cid}.db`);
        const logs = [];
        const source = new MetricsSource({
            dir: tmpDir,
            pollIntervalMs: 0,
            idleCloseMs: 0,
            log: (m) => logs.push(m)
        });
        try {
            const db = new DatabaseSync(dbPath);
            db.close();
            const snap = source.refresh(cid);
            assert.equal(snap.status, 'waiting');
            assert.deepEqual(logs, []);
        } finally {
            source.stop();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
