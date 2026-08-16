'use strict';
/**
 * 生成 DeepSeek 鲸鱼图标集：
 *   resources/icons/<color>/icon.png     256x256 鲸鱼（窗口/任务栏）
 *   resources/icons/<color>/tray.png     32x32   鲸鱼（托盘）
 *   resources/icons/<color>/wordmark.png 鲸鱼 + "deepseek" 字样（品牌/启动页）
 * 九色：red orange yellow green cyan blue purple black white
 * 依赖 sharp（dsh 的传递依赖）。用法：node scripts/make-icon.js
 */
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const APP_ROOT = path.resolve(__dirname, '..');
const COLORS = {
  red: '#ef4444',
  orange: '#f97316',
  yellow: '#facc15',
  green: '#22c55e',
  cyan: '#06b6d4',
  blue: '#3b82f6',
  purple: '#8b5cf6',
  black: '#111111',
  white: '#ffffff'
};

function whalePathD() {
  const svg = fs.readFileSync(path.join(APP_ROOT, 'resources', 'whale.svg'), 'utf8');
  const m = svg.match(/<path[^>]*\sd="([^"]+)"/);
  if (!m) throw new Error('whale.svg 里没找到 path 的 d 属性');
  return m[1];
}

function whaleSvg(d, color) {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50" viewBox="0 0 50 50">' +
    '<path d="' + d + '" fill="' + color + '"/></svg>';
}

function wordmarkSvg(d, color) {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80" viewBox="0 0 320 80">' +
    '<g transform="translate(6 8) scale(1.28)"><path d="' + d + '" fill="' + color + '"/></g>' +
    '<text x="82" y="53" font-family="Segoe UI, Arial, sans-serif" font-size="36" font-weight="700" letter-spacing="0.5" fill="' + color + '">deepseek</text>' +
    '</svg>';
}

(async () => {
  const d = whalePathD();
  const iconsRoot = path.join(APP_ROOT, 'resources', 'icons');
  for (const [name, color] of Object.entries(COLORS)) {
    const dir = path.join(iconsRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    const w = Buffer.from(whaleSvg(d, color));
    await sharp(w, { density: 72 * 16 }).resize(256, 256).png().toFile(path.join(dir, 'icon.png'));
    await sharp(w, { density: 72 * 16 }).resize(32, 32).png().toFile(path.join(dir, 'tray.png'));
    const wm = Buffer.from(wordmarkSvg(d, color));
    await sharp(wm, { density: 144 }).png().toFile(path.join(dir, 'wordmark.png'));
  }
  // 默认 icon.png / tray.png 用黑色（向后兼容 + 兜底）
  fs.copyFileSync(path.join(iconsRoot, 'black', 'icon.png'), path.join(APP_ROOT, 'resources', 'icon.png'));
  fs.copyFileSync(path.join(iconsRoot, 'black', 'tray.png'), path.join(APP_ROOT, 'resources', 'tray.png'));
  console.log('生成完成：9 色鲸鱼图标 + wordmark -> resources/icons/');
})().catch((e) => { console.error('生成失败：' + e.message); process.exit(1); });
