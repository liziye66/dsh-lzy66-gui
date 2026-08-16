'use strict';
/**
 * 从导出的文件夹恢复数据目录；已有 data/ 会先备份为 data.bak-<时间戳>。
 * 用法：node scripts/import.js <导出文件夹>
 */
const fs = require('node:fs');
const path = require('node:path');
const { APP_ROOT, readManifest } = require('./lib');

function main() {
  const src = process.argv[2];
  if (!src) {
    console.error('用法：node scripts/import.js <导出文件夹>');
    process.exit(1);
  }
  const abs = path.resolve(src);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    console.error('不是有效文件夹：' + abs);
    process.exit(1);
  }

  const manifest = readManifest();
  const dataDir = path.join(APP_ROOT, manifest.dataDir || 'data');

  if (fs.existsSync(dataDir)) {
    const bak = dataDir + '.bak-' + Date.now();
    fs.renameSync(dataDir, bak);
    console.log('已备份原数据目录：' + bak);
  }
  fs.cpSync(abs, dataDir, { recursive: true });
  console.log('导入完成：' + dataDir);
}

main();
