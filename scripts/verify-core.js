'use strict';
/**
 * 无头验证核心机制（不依赖 Electron / GUI）：
 *   1. DSH_HOME 重定向到工作区临时目录
 *   2. 用 bootstrap 模板首次初始化 desktop profile
 *   3. --patch app.patch.yml 生效（client-hmr 被禁用）
 *   4. --port 0 动态端口 + URL 行握手 + 前端返回 200 + 注入 __DSH_BOOT__
 * 全部通过打印 PASS 并退出 0，否则 FAIL 并退出 1。
 */
const fs = require('node:fs');
const path = require('node:path');
const { APP_ROOT, readManifest, resolveDshBin, ensureFirstRun, runDshOnce, spawnDshWeb } = require('./lib');

let failed = false;
function check(label, ok, detail) {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + label + (detail ? '  -- ' + detail : ''));
  if (!ok) failed = true;
}

async function main() {
  console.log('== DSH Desktop 核心机制验证 ==\n');

  const manifest = readManifest();
  console.log('manifest: ' + manifest.name + ' v' + manifest.appVersion + ', profile=' + manifest.profile + ', dsh=' + manifest.dsh.pinned);

  const dshBin = resolveDshBin();
  check('找到 dsh bin', !!dshBin, dshBin || '');
  if (!dshBin) return;

  // 工作区内的临时目录（不污染真实 data/，且沙箱允许写）。
  const tmpHome = fs.mkdtempSync(path.join(APP_ROOT, '.verify-'));
  check('临时 DSH_HOME 已创建', fs.existsSync(tmpHome), tmpHome);

  const profileDir = ensureFirstRun(tmpHome, manifest);
  check('首次运行初始化 desktop profile', fs.existsSync(path.join(profileDir, 'package.json')), profileDir);

  const patchPath = path.join(APP_ROOT, manifest.patch);
  check('app.patch.yml 存在', fs.existsSync(patchPath), patchPath);

  // 1) dump-config 验证 patch 覆盖：client-hmr 条目应带 disabled: true
  const dump = runDshOnce({ dshBin, args: ['--profile', manifest.profile, '--patch', patchPath, '--dump-config'], home: tmpHome });
  const i = dump.stdout ? dump.stdout.indexOf('client-hmr') : -1;
  const disabledNear = i >= 0 && dump.stdout.slice(i, i + 200).indexOf('disabled: true') >= 0;
  check('--patch 覆盖生效（client-hmr 被禁用）', dump.status === 0 && disabledNear);
  if (dump.status !== 0 && dump.stderr) console.log('  stderr:\n' + dump.stderr.split('\n').slice(-10).join('\n'));

  // 2) 启动 + 握手
  const { child, url } = spawnDshWeb({ dshBin, home: tmpHome, patchPath, profile: manifest.profile });
  try {
    const u = await url;
    check('--port 0 拿到 URL 行', !!u && u.indexOf('http://127.0.0.1:') === 0, u);
    const resp = await fetch(u);
    const body = await resp.text();
    check('前端返回 200', resp.status === 200, String(resp.status));
    check('注入 __DSH_BOOT__', body.indexOf('__DSH_BOOT__') >= 0, body.length + ' bytes');
  } catch (e) {
    check('启动/握手', false, String((e && e.message) || e));
  } finally {
    try { child.kill(); } catch (_) {}
  }

  // 清理
  try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch (_) {}

  console.log(failed ? '\n== 结果：FAIL ==' : '\n== 结果：PASS ==');
}

main().then(() => process.exit(failed ? 1 : 0));
