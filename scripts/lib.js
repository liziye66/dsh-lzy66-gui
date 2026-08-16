'use strict';
const { spawn, spawnSync } = require('node:child_process');
const { existsSync, mkdirSync, copyFileSync, readFileSync, openSync, closeSync } = require('node:fs');
const path = require('node:path');

const APP_ROOT = path.resolve(__dirname, '..');

function readManifest(root) {
  root = root || APP_ROOT;
  return JSON.parse(readFileSync(path.join(root, 'app.manifest.json'), 'utf8'));
}

function resolveDshBin(startDir) {
  startDir = startDir || APP_ROOT;
  let dir = startDir;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function resolveDataHome(manifest, env, root) {
  env = env || process.env;
  root = root || APP_ROOT;
  const fromEnv = env.DSH_HOME;
  if (fromEnv && fromEnv.trim().length > 0) return path.resolve(fromEnv);
  return path.join(root, manifest.dataDir || 'data');
}

function ensureFirstRun(dataHome, manifest, bootstrapDir) {
  bootstrapDir = bootstrapDir || path.join(APP_ROOT, 'resources', 'bootstrap');
  const profileDir = path.join(dataHome, 'profiles', manifest.profile || 'desktop');
  if (existsSync(path.join(profileDir, 'package.json'))) return profileDir;
  mkdirSync(profileDir, { recursive: true });
  for (const [src, dst] of [
    ['profile.package.json', 'package.json'],
    ['cordis.patch.yml', 'cordis.patch.yml'],
    ['pnpm-workspace.yaml', 'pnpm-workspace.yaml']
  ]) {
    const s = path.join(bootstrapDir, src);
    if (existsSync(s)) copyFileSync(s, path.join(profileDir, dst));
  }
  return profileDir;
}

/** 一次性运行 dsh（如 --dump-config）。stdio 走临时文件（避免管道），返回 { status, stdout, stderr }。 */
function runDshOnce({ dshBin, args, home, cwd }) {
  const outPath = path.join(home, '.dump.stdout.log');
  const errPath = path.join(home, '.dump.stderr.log');
  const outFd = openSync(outPath, 'w');
  const errFd = openSync(errPath, 'w');
  const r = spawnSync(process.execPath, [dshBin, ...args], {
    env: { ...process.env, DSH_HOME: home },
    cwd: cwd || APP_ROOT,
    stdio: ['ignore', outFd, errFd]
  });
  try { closeSync(outFd); } catch (_) {}
  try { closeSync(errFd); } catch (_) {}
  return {
    status: r.status,
    stdout: existsSync(outPath) ? readFileSync(outPath, 'utf8') : '',
    stderr: existsSync(errPath) ? readFileSync(errPath, 'utf8') : ''
  };
}

/**
 * 后台拉起 dsh web。stdio 重定向到 data/logs 下的日志文件（避免管道、得到持久日志）。
 * 返回 { child, url, stderrPath }，其中 url 是对 stdout 日志轮询得到的 Promise。
 */
function spawnDshWeb({ dshBin, home, patchPath, profile, cwd }) {
  const args = ['--profile', profile, '--patch', patchPath, '--port', '0'];
  const logDir = path.join(home, 'logs');
  mkdirSync(logDir, { recursive: true });
  const stdoutPath = path.join(logDir, 'dsh.stdout.log');
  const stderrPath = path.join(logDir, 'dsh.stderr.log');
  const outFd = openSync(stdoutPath, 'w');
  const errFd = openSync(stderrPath, 'w');

  let child;
  try {
    child = spawn(process.execPath, [dshBin, ...args], {
      env: { ...process.env, DSH_HOME: home },
      cwd: cwd || APP_ROOT,
      stdio: ['ignore', outFd, errFd],
      windowsHide: true
    });
  } finally {
    try { closeSync(outFd); } catch (_) {}
    try { closeSync(errFd); } catch (_) {}
  }

  const url = waitForUrl(stdoutPath, child);
  return { child, url, stderrPath };
}

/** 轮询 stdout 日志文件，等待 "dsh web: http://127.0.0.1:PORT" 出现。 */
function waitForUrl(stdoutPath, child, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let settled = false;
    const iv = setInterval(() => {
      if (settled) return;
      try {
        const text = readFileSync(stdoutPath, 'utf8');
        const m = text.match(/dsh web:\s+(http:\/\/\S+)/);
        if (m) { settled = true; clearInterval(iv); resolve(m[1]); return; }
      } catch (_) {}
      if (Date.now() - started > timeoutMs) {
        settled = true; clearInterval(iv); reject(new Error('等待 dsh web URL 超时（' + timeoutMs + 'ms）'));
      }
    }, 200);
    child.on('error', (e) => { settled = true; clearInterval(iv); reject(e); });
    child.on('exit', (code) => { settled = true; clearInterval(iv); reject(new Error('dsh 提前退出，code=' + code)); });
  });
}

module.exports = { APP_ROOT, readManifest, resolveDshBin, resolveDataHome, ensureFirstRun, runDshOnce, spawnDshWeb };
