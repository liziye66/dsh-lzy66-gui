'use strict';
/**
 * 裸 https 下载 electron 预编译 zip（绕过 undici fetch 在部分代理/沙箱下的失败）。
 * 用法：node scripts/download-electron.js <url> <out.zip>
 * 例：node scripts/download-electron.js https://npmmirror.com/mirrors/electron/43.4.0/electron-v43.4.0-win32-x64.zip e.zip
 */
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const { URL } = require('node:url');

const startUrl = process.argv[2];
const outPath = process.argv[3];
if (!startUrl || !outPath) {
  console.error('用法：node scripts/download-electron.js <url> <out.zip>');
  process.exit(1);
}

function get(u, redirects) {
  return new Promise((resolve, reject) => {
    if (redirects > 10) return reject(new Error('重定向过多'));
    const lib = u.startsWith('https:') ? https : http;
    const req = lib.get(u, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        process.stderr.write('[302] ' + res.headers.location + '\n');
        return resolve(get(new URL(res.headers.location, u).toString(), redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      const ws = fs.createWriteStream(outPath);
      let total = 0;
      let lastDot = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total - lastDot >= 20 * 1024 * 1024) { lastDot = total; process.stderr.write((total / 1048576).toFixed(0) + 'MB '); }
      });
      res.pipe(ws);
      ws.on('finish', () => ws.close(() => resolve(total)));
      ws.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(600000, () => req.destroy(new Error('下载超时')));
  });
}

get(startUrl, 0).then((bytes) => {
  console.log('\n下载完成：' + (bytes / 1048576).toFixed(1) + ' MB -> ' + outPath);
}).catch((e) => {
  console.error('下载失败：' + e.message);
  process.exit(1);
});
