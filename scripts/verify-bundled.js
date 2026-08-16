'use strict';
/**
 * 用捆绑的原版 Node 跑捆绑的 dsh，验证 HMR 等原生插件正常加载
 * （回归点：Electron 内嵌 Node 下会报 "expose-internals is required"）。
 * 用法：node scripts/verify-bundled.js [bundleRoot]
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const bundle = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..', 'release', 'win-unpacked');
const appRoot = path.join(bundle, 'resources', 'app');
const nodeExe = path.join(appRoot, 'resources', 'node', 'node.exe');
const dshBin = path.join(appRoot, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const patch = path.join(appRoot, 'config', 'app.patch.yml');

function check(label, ok, detail) {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + label + (detail ? '  -- ' + detail : ''));
  if (!ok) process.exitCode = 1;
}

check('捆绑 node.exe', fs.existsSync(nodeExe), nodeExe);
check('捆绑 dsh bin', fs.existsSync(dshBin), dshBin);
check('捆绑 app.patch.yml', fs.existsSync(patch), patch);
if (!fs.existsSync(nodeExe) || !fs.existsSync(dshBin) || !fs.existsSync(patch)) {
  console.log('bundle 不完整，退出');
  process.exit(1);
}

const home = fs.mkdtempSync(path.join(bundle, '.verify-'));

// 与 main.js 的 ensureFirstRun 一致：从捆绑 bootstrap 种子化 desktop profile
const profileDir = path.join(home, 'profiles', 'desktop');
fs.mkdirSync(profileDir, { recursive: true });
const bootstrapDir = path.join(appRoot, 'resources', 'bootstrap');
for (const [src, dst] of [['profile.package.json', 'package.json'], ['cordis.patch.yml', 'cordis.patch.yml'], ['pnpm-workspace.yaml', 'pnpm-workspace.yaml']]) {
  const s = path.join(bootstrapDir, src);
  if (fs.existsSync(s)) fs.copyFileSync(s, path.join(profileDir, dst));
}

const logDir = path.join(home, 'logs');
fs.mkdirSync(logDir, { recursive: true });
const outPath = path.join(logDir, 'dsh.stdout.log');
const errPath = path.join(logDir, 'dsh.stderr.log');
const outFd = fs.openSync(outPath, 'w');
const errFd = fs.openSync(errPath, 'w');

// TMP/TEMP 指向工作区，绕过开发沙箱对 OS 临时目录的写限制（真机无此限制，不影响）
const child = spawn(nodeExe, [dshBin, '--profile', 'desktop', '--patch', patch, '--port', '0'], {
  env: { ...process.env, DSH_HOME: home, TMP: home, TEMP: home, TMPDIR: home },
  cwd: appRoot,
  stdio: ['ignore', outFd, errFd],
  windowsHide: true
});
try { fs.closeSync(outFd); } catch (_) {}
try { fs.closeSync(errFd); } catch (_) {}

function waitUrl(timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const iv = setInterval(() => {
      try {
        const t = fs.readFileSync(outPath, 'utf8');
        const m = t.match(/dsh web:\s+(http:\/\/\S+)/);
        if (m) { clearInterval(iv); resolve(m[1]); return; }
      } catch (_) {}
      if (Date.now() - started > timeoutMs) { clearInterval(iv); reject(new Error('等待 URL 超时')); }
    }, 200);
    child.on('error', (e) => { clearInterval(iv); reject(e); });
    child.on('exit', (c) => {
      clearInterval(iv);
      let errTail = '';
      try { errTail = fs.readFileSync(errPath, 'utf8').slice(-2500); } catch (_) {}
      reject(new Error('dsh 提前退出 code=' + c + '\n--- stderr ---\n' + errTail));
    });
  });
}

(async () => {
  try {
    const u = await waitUrl();
    check('--port 0 拿到 URL', /^http:\/\/127\.0\.0\.1:\d+$/.test(u), u);
    const r = await fetch(u);
    const body = await r.text();
    check('前端 200', r.status === 200, String(r.status));
    check('注入 __DSH_BOOT__', body.includes('__DSH_BOOT__'), body.length + ' bytes');
    const err = fs.readFileSync(errPath, 'utf8');
    check('无 expose-internals 报错', !err.includes('expose-internals'));
  } catch (e) {
    check('启动/握手', false, String((e && e.message) || e));
  } finally {
    try { child.kill(); } catch (_) {}
    try { fs.rmSync(home, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(process.exitCode === 1 ? '== FAIL ==' : '== PASS ==');
})();
