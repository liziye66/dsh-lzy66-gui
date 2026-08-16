'use strict';
/**
 * 导出数据目录（data/）为同级文件夹（用于跨机器迁移 / 备份）。
 * 排除派生的 profiles/node_modules（junction 回退，启动时自动重建，不可移植也无须转移）。
 * 用法：node scripts/export.js [目标目录]
 */
const fs = require('node:fs');
const path = require('node:path');
const { APP_ROOT, readManifest } = require('./lib');

function main() {
  const manifest = readManifest();
  const dataDir = path.join(APP_ROOT, manifest.dataDir || 'data');
  if (!fs.existsSync(dataDir)) {
    console.error('没有数据目录：' + dataDir);
    process.exit(1);
  }

  const out = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(APP_ROOT, 'dsh-desktop-data-export-' + new Date().toISOString().replace(/[:.]/g, '-'));

  const fallback = path.join('profiles', 'node_modules');

  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(dataDir, out, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(dataDir, src);
      return !(rel === fallback || rel.startsWith(fallback + path.sep));
    }
  });
  console.log('导出完成：' + out);
}

main();
