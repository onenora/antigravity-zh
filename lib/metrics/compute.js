'use strict';

function computeLastCall(record) {
    const u = record.usage;
    const totalInput = u.inputTokens + u.cacheWriteTokens + u.cacheReadTokens;
    const ttftMs = record.ttftMs;
    const streamingMs = record.streamingMs;

    const totalDurationSec = (ttftMs !== null || streamingMs !== null)
        ? ((ttftMs || 0) + (streamingMs || 0)) / 1000
        : 0;

    const tokPerSec = (totalDurationSec > 0 && u.outputTokens > 0)
        ? u.outputTokens / totalDurationSec
        : null;

    const streamTokPerSec = (streamingMs !== null && streamingMs >= 1000 && u.responseTokens >= 50)
        ? u.responseTokens / (streamingMs / 1000)
        : null;

    const cacheHitRate = totalInput > 0 ? u.cacheReadTokens / totalInput : null;

    return {
        model: record.model || null,
        inputUncached: u.inputTokens,
        cacheWrite: u.cacheWriteTokens,
        cacheRead: u.cacheReadTokens,
        totalInput,
        outputTokens: u.outputTokens,
        thinkingTokens: u.thinkingTokens,
        responseTokens: u.responseTokens,
        ttftMs,
        streamingMs,
        tokPerSec,
        streamTokPerSec,
        cacheHitRate,
    };
}

function toSnapshot(record, meta = {}) {
    let status = meta.status;
    let reason = meta.reason || null;
    let model = null;
    let lastCall = null;

    if (!status) {
        if (!record || record.empty) {
            status = 'waiting';
        } else if (record.incompatible) {
            status = 'incompatible';
            reason = reason || record.reason || 'decode_error';
        } else {
            status = 'ready';
            lastCall = computeLastCall(record);
            model = lastCall.model;
        }
    }

    return {
        status,
        reason,
        cascadeId: meta.cascadeId || null,
        model,
        lastCall,
        updatedAt: Date.now(),
    };
}

module.exports = { computeLastCall, toSnapshot };
