const fs = require('fs');
const path = require('path');

/**
 * 同目录写临时文件再原子 rename，避免 fs.watch 读取端读到截断或半写入的文件。
 */
function writeFileAtomic(filePath, content, options = {}) {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(
        dir,
        `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
    );
    try {
        fs.writeFileSync(tmp, content, options);
        fs.renameSync(tmp, filePath);
    } catch (err) {
        try { fs.rmSync(tmp, { force: true }); } catch {}
        throw err;
    }
}

/**
 * 原子复制单个文件（保留可执行权限位），不破坏父目录 inode。
 */
function copyFileAtomic(srcPath, dstPath) {
    const dir = path.dirname(dstPath);
    fs.mkdirSync(dir, { recursive: true });
    const mode = fs.statSync(srcPath).mode & 0o777;
    const tmp = path.join(
        dir,
        `.${path.basename(dstPath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
    );
    try {
        fs.copyFileSync(srcPath, tmp);
        try { fs.chmodSync(tmp, mode); } catch {}
        fs.renameSync(tmp, dstPath);
    } catch (err) {
        try { fs.rmSync(tmp, { force: true }); } catch {}
        throw err;
    }
}

module.exports = { writeFileAtomic, copyFileAtomic };
