'use strict';
/**
 * 下载并解压原版 Node 到 resources/node/node.exe，作为 dsh 的侧车运行时。
 * Electron 内嵌 Node 的 ABI 与普通 Node 不同，dsh 的原生插件（node-addon-require-builtin 等）
 * 在其下无法加载，故 dsh 必须跑在独立原版 Node 上；Electron 只管窗口。
 * 用法：node scripts/download-node.js [version]   （默认 24.16.0；可用 NODE_MIRROR 覆盖镜像）
 */
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');
const { URL } = require('node:url');

const APP_ROOT = path.resolve(__dirname, '..');
const version = process.argv[2] || '24.16.0';
const mirror = process.env.NODE_MIRROR || 'https://npmmirror.com/mirrors/node';
const url = mirror + '/v' + version + '/node-v' + version + '-win-x64.zip';
const zip = path.join(APP_ROOT, '.node-tmp.zip');
const nodeDir = path.join(APP_ROOT, 'resources', 'node');

function get(u, redirects) {
  return new Promise((resolve, reject) => {
    if (redirects > 10) return reject(new Error('重定向过多'));
    const lib = u.startsWith('https:') ? https : http;
    const req = lib.get(u, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(get(new URL(res.headers.location, u).toString(), redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const ws = fs.createWriteStream(zip);
      let total = 0, last = 0;
      res.on('data', (c) => { total += c.length; if (total - last >= 10 * 1024 * 1024) { last = total; process.stderr.write((total / 1048576).toFixed(0) + 'MB '); } });
      res.pipe(ws);
      ws.on('finish', () => ws.close(() => resolve(total)));
      ws.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(300000, () => req.destroy(new Error('下载超时')));
  });
}

(async () => {
  console.log('下载 Node ' + version + ' ...');
  fs.rmSync(zip, { force: true });
  const bytes = await get(url, 0);
  console.log('\n下载完成 ' + (bytes / 1048576).toFixed(1) + ' MB，解压 node.exe ...');
  fs.mkdirSync(nodeDir, { recursive: true });
  execSync('tar -xf "' + zip + '" -C "' + nodeDir + '" --strip-components=1 node-v' + version + '-win-x64/node.exe', { stdio: 'inherit' });
  fs.rmSync(zip, { force: true });
  const exe = path.join(nodeDir, 'node.exe');
  if (!fs.existsSync(exe)) throw new Error('解压后未找到 node.exe');
  console.log('完成：' + exe + ' (' + (fs.statSync(exe).size / 1048576).toFixed(1) + ' MB)');
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
