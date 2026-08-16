'use strict';
/**
 * 同步上游 dsh：
 *   1. 确定目标版本（--to <ver>；否则用 npm view 取最新）
 *   2. 更新 app.manifest.json 的 dsh.pinned 与 package.json 的依赖为精确版本
 *   3. npm install --save-exact
 *   4. 回归：verify-core（开发闭包） -> build-portable -> verify-bundled（捆绑包）
 * App 专属文件（config/app.patch.yml、resources/bootstrap/*）不参与更新，绝不覆盖。
 * 支持 --dry-run 只打印不执行；--skip-bundle 跳过捆绑包回归（快速 bump）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');
const { APP_ROOT, readManifest } = require('./lib');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i < process.argv.length - 1 ? process.argv[i + 1] : undefined;
}

function npmViewLatest(pkg) {
  return execSync('npm view ' + pkg + ' version', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function main() {
  const dry = process.argv.includes('--dry-run');
  const skipBundle = process.argv.includes('--skip-bundle');
  const manifestPath = path.join(APP_ROOT, 'app.manifest.json');
  const pkgPath = path.join(APP_ROOT, 'package.json');
  const manifest = readManifest();
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

  const current = manifest.dsh.pinned;
  const target = arg('--to') || npmViewLatest(manifest.dsh.package);
  console.log('dsh: ' + current + ' -> ' + target + (dry ? '  (dry-run)' : ''));
  if (target === current) {
    console.log('已是最新，无需更新。');
    return;
  }

  manifest.dsh.pinned = target;
  pkg.dependencies[manifest.dsh.package] = target;

  if (dry) {
    console.log('将写入 app.manifest.json 与 package.json（精确版本），随后 npm install 并跑完整回归（verify-core + build-portable + verify-bundled）。');
    return;
  }

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

  console.log('npm install ...');
  execSync('npm install ' + manifest.dsh.package + '@' + target + ' --save-exact', { cwd: APP_ROOT, stdio: 'inherit' });

  console.log('verify-core ...');
  execSync('node scripts/verify-core.js', { cwd: APP_ROOT, stdio: 'inherit' });

  if (skipBundle) {
    console.log('（已跳过捆绑包回归：--skip-bundle）');
  } else {
    const nodeExe = path.join(APP_ROOT, 'resources', 'node', 'node.exe');
    if (!fs.existsSync(nodeExe)) {
      console.log('提示：缺少 resources/node/node.exe，verify-bundled 需要它；先运行 node scripts/download-node.js。');
    }
    console.log('build-portable ...');
    execSync('node scripts/build-portable.js --zip', { cwd: APP_ROOT, stdio: 'inherit' });
    console.log('verify-bundled ...');
    execSync('node scripts/verify-bundled.js', { cwd: APP_ROOT, stdio: 'inherit' });
  }

  console.log('\n完成。config/app.patch.yml 与 resources/bootstrap/* 未改动；git diff 应只看到版本号与 lockfile。');
}

main();
