'use strict';
/**
 * 便携包组装（electron-builder 之外的备选，也适用于受限/离线环境）：
 *   release/win-unpacked/ = electron 运行时 + resources/app（App 文件 + dsh 闭包 + node.exe）
 * 默认增量：electron、node.exe、dsh 闭包这些稳定大块只在缺失时复制，平时只覆盖 App 文件。
 * 用法：
 *   node scripts/build-portable.js            # 增量，只出目录（最快）
 *   node scripts/build-portable.js --zip      # 增量 + 打 zip
 *   node scripts/build-portable.js --full --zip   # 全量重建（清空后重拷所有大块）
 *   node scripts/build-portable.js --out <dir>     # 指定输出目录
 */
const fs = require('node:fs');
const path = require('node:path');
const { execSync, spawn } = require('node:child_process');
const { APP_ROOT, readManifest } = require('./lib');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i < process.argv.length - 1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const doZip = process.argv.includes('--zip');
  const full = process.argv.includes('--full');
  const manifest = readManifest();
  const productName = manifest.name || 'DSH Desktop';

  const electronDist = path.join(APP_ROOT, 'node_modules', 'electron', 'dist');
  if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
    console.error('缺少 electron 运行时：' + path.join(electronDist, 'electron.exe') + '。请先 npm install electron。');
    process.exit(1);
  }
  const nodeExeSrc = path.join(APP_ROOT, 'resources', 'node', 'node.exe');
  if (!fs.existsSync(nodeExeSrc)) {
    console.warn('警告：缺少原版 Node 运行时（resources/node/node.exe）。打包后 dsh 侧车会回退到 PATH 上的 node；换机前请先运行 node scripts/download-node.js 再打包。');
  }

  const outOverride = arg('--out');
  const outRoot = outOverride ? path.resolve(APP_ROOT, outOverride) : path.join(APP_ROOT, 'release', 'win-unpacked');

  const productExe = path.join(outRoot, productName + '.exe');
  const dshBinDst = path.join(outRoot, 'resources', 'app', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  const nodeExeDst = path.join(outRoot, 'resources', 'app', 'resources', 'node', 'node.exe');

  if (full) {
    console.log('0) 全量重建（--full）：清空输出目录 ...');
    fs.rmSync(outRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
  fs.mkdirSync(outRoot, { recursive: true });

  // 1) electron 运行时（稳定，~200MB）
  if (full || !fs.existsSync(productExe)) {
    console.log('1) 复制 electron 运行时 ...');
    fs.cpSync(electronDist, outRoot, { recursive: true, force: true });
  } else {
    console.log('1) 跳过 electron（已存在；--full 可强制重拷）');
  }

  // 2) App 文件（小、常变）
  const appDir = path.join(outRoot, 'resources', 'app');
  fs.mkdirSync(appDir, { recursive: true });
  console.log('2) 复制 App 文件 ...');
  for (const name of ['main.js', 'preload.js', 'app.manifest.json', 'package.json', 'config', 'scripts']) {
    const src = path.join(APP_ROOT, name);
    const dst = path.join(appDir, name);
    if (fs.existsSync(src)) fs.cpSync(src, dst, { recursive: true, force: true });
  }
  // resources 里除 node/ 外（图标、启动页、whale.svg 等）都覆盖
  const resSrc = path.join(APP_ROOT, 'resources');
  const resDst = path.join(appDir, 'resources');
  fs.mkdirSync(resDst, { recursive: true });
  fs.cpSync(resSrc, resDst, {
    recursive: true,
    force: true,
    filter: (src) => {
      const rel = path.relative(resSrc, src);
      if (!rel) return true;
      return rel.split(path.sep)[0] !== 'node';
    }
  });

  // 3) 原版 Node 运行时（稳定，~88MB）
  if (full || !fs.existsSync(nodeExeDst)) {
    console.log('3) 复制原版 Node 运行时 ...');
    fs.cpSync(path.join(resSrc, 'node'), path.join(resDst, 'node'), { recursive: true, force: true });
  } else {
    console.log('3) 跳过 node.exe（已存在；--full 可强制重拷）');
  }

  // 4) dsh 闭包（稳定，~246MB）
  if (full || !fs.existsSync(dshBinDst)) {
    console.log('4) 复制 dsh 闭包 node_modules（排除 electron/.bin） ...');
    const srcNm = path.join(APP_ROOT, 'node_modules');
    const dstNm = path.join(appDir, 'node_modules');
    const skipTop = new Set(['electron', '.bin', '.package-lock.json', '.cache']);
    fs.cpSync(srcNm, dstNm, {
      recursive: true,
      force: true,
      filter: (src) => {
        const rel = path.relative(srcNm, src);
        if (!rel) return true;
        return !skipTop.has(rel.split(path.sep)[0]);
      }
    });
  } else {
    console.log('4) 跳过 dsh 闭包（已存在；--full 可强制重拷）');
  }

  // 5) 重命名可执行文件
  console.log('5) 重命名可执行文件 ...');
  const exeFrom = path.join(outRoot, 'electron.exe');
  if (fs.existsSync(exeFrom)) {
    if (fs.existsSync(productExe)) fs.rmSync(productExe, { force: true });
    fs.renameSync(exeFrom, productExe);
  }

  // 校验
  const checks = [
    [productExe, '可执行文件'],
    [path.join(appDir, 'main.js'), 'main.js'],
    [dshBinDst, 'dsh bin.js']
  ];
  let ok = true;
  for (const [p, label] of checks) {
    const good = fs.existsSync(p);
    if (!good) ok = false;
    console.log((good ? '  PASS ' : '  FAIL ') + label + '  -- ' + p);
  }

  if (doZip) {
    const safeName = productName.replace(/ /g, '-');
    const zip = path.join(APP_ROOT, 'release', safeName + '-v' + manifest.appVersion + '-portable-win32-x64.zip');
    fs.rmSync(zip, { force: true, maxRetries: 10, retryDelay: 500 });
    console.log('6) 打包 zip ...');

    // 计算未压缩总大小（排除 data），作为进度分母
    let totalBytes = 0;
    (function walk(dir) {
      let entries;
      try { entries = fs.readdirSync(dir); } catch (_) { return; }
      for (const name of entries) {
        const full = path.join(dir, name);
        if (full.replace(/\\/g, '/').replace(/\/$/, '').endsWith('resources/app/data')) continue;
        let st;
        try { st = fs.lstatSync(full); } catch (_) { continue; }
        if (st.isDirectory()) walk(full);
        else if (st.isFile()) totalBytes += st.size;
      }
    })(outRoot);

    const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
    const totalMb = mb(totalBytes);
    const child = spawn('tar', ['-a', '-c', '-f', zip, '-C', outRoot, '--exclude=resources/app/data', '.'], { stdio: ['ignore', 'ignore', 'inherit'] });

    const iv = setInterval(() => {
      let cur = 0;
      try { cur = fs.statSync(zip).size; } catch (_) {}
      process.stdout.write('\r  打包中：' + mb(cur) + ' / ' + totalMb + '    ');
    }, 250);

    const code = await new Promise((resolve) => child.on('exit', resolve));
    clearInterval(iv);
    const finalSize = fs.existsSync(zip) ? fs.statSync(zip).size : 0;
    process.stdout.write('\r  打包完成：' + mb(finalSize) + '（未压缩共 ' + totalMb + '）    \n');
    if (code !== 0) { console.error('tar 退出码 ' + code); process.exit(1); }
    console.log('zip -> ' + zip);
  }

  console.log(ok ? '\n便携包就绪：' + outRoot : '\n便携包校验失败，见上方 FAIL。');
  if (!ok) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
