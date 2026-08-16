'use strict';

/**
 * DSH Desktop —— Electron 外壳。
 *
 * 职责单一：拉起内置的 dsh web 服务（本地 127.0.0.1，动态端口），
 * 用 BrowserWindow 加载它的 URL。窗口里渲染的 UI 与网页版 100% 一致，
 * 因为就是同一个 SPA、同一个后端进程。
 *
 * 数据目录（DSH_HOME）默认指向本 App 旁边的 data/，实现便携与一键转移。
 * 程序（本目录，除 data/ 外）与数据（data/）彻底分离：删掉 data/ 即回到出厂状态。
 */

const { app, BrowserWindow, dialog, Tray, Menu, nativeImage, nativeTheme, ipcMain } = require('electron');
const { spawn, execSync } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, copyFileSync, cpSync, readFileSync, writeFileSync, appendFileSync, openSync, closeSync, readdirSync, statSync, rmSync, symlinkSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');


const APP_ROOT = __dirname;
const MANIFEST_PATH = path.join(APP_ROOT, 'app.manifest.json');
const BOOTSTRAP_DIR = path.join(APP_ROOT, 'resources', 'bootstrap');

// 无头冒烟：加载完成后自动退出（CI/自测用，正常双击不设此变量）。
const SMOKE_MODE = process.env.DSH_DESKTOP_SMOKE === '1';

function readManifest() {
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
}

/** 从 startDir 向上逐级查找 node_modules/@deepseek-ai/dsh/lib/bin.js（开发/打包两用）。 */
function resolveDshBin(startDir) {
  let dir = startDir;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** 数据根目录：环境变量 DSH_HOME 优先，否则 App 旁边的 data/（便携）。 */
function resolveDataHome(manifest) {
  const fromEnv = process.env.DSH_HOME;
  if (fromEnv && fromEnv.trim().length > 0) return path.resolve(fromEnv);
  return path.join(APP_ROOT, manifest.dataDir || 'data');
}

/** 首次运行：用 bootstrap 模板初始化 desktop profile（仅当 profile 尚不存在）。 */
function ensureFirstRun(dataHome, manifest, bootstrapDir) {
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

/**
 * dsh 的 Node 运行时：优先捆绑的原版 Node（resources/node/node.exe），
 * 否则回退到 PATH 上的 node（开发态）。
 *
 * 不能用 Electron 内嵌 Node（ELECTRON_RUN_AS_NODE）跑 dsh：其 ABI 与普通 Node 不同，
 * dsh 的原生插件（node-addon-require-builtin 等）在其下无法加载，HMR 会报
 * "expose-internals is required"。
 */
function resolveNodeBin() {
  const bundled = path.join(APP_ROOT, 'resources', 'node', 'node.exe');
  if (existsSync(bundled)) return bundled;
  return 'node';
}

/**
 * 拉起 dsh web：
 * - 用原版 Node 侧车（见 resolveNodeBin），Electron 只管窗口。
 * - --port 0 让系统分配空闲端口，避免与既有 GUI（默认 3080）冲突。
 * - stdio 重定向到 data/logs 日志文件（避免管道、得到持久日志）。
 */
function spawnDsh({ dshBin, dataHome, patchPath, profile, cwd }) {
  const args = ['--profile', profile, '--patch', patchPath, '--port', '0'];
  const logDir = path.join(dataHome, 'logs');
  mkdirSync(logDir, { recursive: true });
  const stdoutPath = path.join(logDir, 'dsh.stdout.log');
  const stderrPath = path.join(logDir, 'dsh.stderr.log');
  const outFd = openSync(stdoutPath, 'w');
  const errFd = openSync(stderrPath, 'w');

  const nodeBin = resolveNodeBin();
  // 把捆绑的 uv/uvx（resources/tools）加进 PATH，供 MCP 插件 spawn uvx 使用
  const toolsDir = path.join(APP_ROOT, 'resources', 'tools');
  const env = { ...process.env, DSH_HOME: dataHome, DSH_SKIN_PROFILE: profile };
  if (existsSync(path.join(toolsDir, 'uvx.exe'))) {
    env.PATH = toolsDir + path.delimiter + (process.env.PATH || '');
  }
  let child;
  try {
    child = spawn(nodeBin, [dshBin, ...args], {
      env,
      cwd: cwd || APP_ROOT,
      stdio: ['ignore', outFd, errFd],
      windowsHide: true
    });
  } finally {
    try { closeSync(outFd); } catch (_) {}
    try { closeSync(errFd); } catch (_) {}
  }
  return { child, stdoutPath, stderrPath };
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
        settled = true; clearInterval(iv); reject(new Error('启动超时（' + Math.round(timeoutMs / 1000) + 's）。dsh 可能仍在加载（首次运行/杀毒扫描较慢），日志见 data/logs/dsh.stderr.log'));
      }
    }, 200);
    child.on('error', (e) => { settled = true; clearInterval(iv); reject(e); });
    child.on('exit', (code) => { settled = true; clearInterval(iv); reject(new Error('dsh 提前退出，code=' + code)); });
  });
}

let server = null; // { child, url, win, stderrPath }
let tray = null;
let quitting = false; // 托盘常驻：关窗=隐藏，只有真正退出才置 true
let autoStart = false; // 开机自启状态（自维护，避免 Windows 下路径比对差异）
let closeAction = 'ask'; // 关闭行为：'ask' 询问 | 'tray' 最小化到托盘 | 'quit' 直接退出
let closeDialogOpen = false; // 防止连点 X 弹出多个弹窗
let iconColor = 'auto'; // 图标颜色：'auto' | 'red' | 'orange' | ... | 'black' | 'white'
let brandCssKey = null; // 注入到网页 GUI 的品牌色 CSS 的 key（removeInsertedCSS 用）
let guiLoaded = false; // GUI 页面是否已加载（重载后重新注入品牌色）
const ICON_COLORS = [
  { name: 'red', label: '赤' },
  { name: 'orange', label: '橙' },
  { name: 'yellow', label: '黄' },
  { name: 'green', label: '绿' },
  { name: 'cyan', label: '青' },
  { name: 'blue', label: '蓝' },
  { name: 'purple', label: '紫' },
  { name: 'black', label: '黑' },
  { name: 'white', label: '白' }
];
// 与 make-icon.js 里的 COLORS 一致
const ICON_COLOR_HEX = {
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

async function startServer() {
  const manifest = readManifest();
  const dataHome = resolveDataHome(manifest);
  ensureFirstRun(dataHome, manifest, BOOTSTRAP_DIR);
  const dshBin = resolveDshBin(APP_ROOT);
  if (!dshBin) {
    throw new Error('找不到 @deepseek-ai/dsh；请先在 App 目录运行 npm install 安装依赖。');
  }
  const patchPath = path.join(APP_ROOT, manifest.patch || 'config/app.patch.yml');
  // 启动前自愈：npm install 可能剪掉皮肤中心的 junction，这里重建回来
  healActiveSkinJunction(path.join(dataHome, 'profiles', manifest.profile || 'desktop'), dataHome);
  const { child, stdoutPath, stderrPath } = spawnDsh({
    dshBin, dataHome, patchPath,
    profile: manifest.profile || 'desktop',
    cwd: APP_ROOT
  });
  const url = await waitForUrl(stdoutPath, child);
  return { child, url, dataHome, stderrPath };
}

function stopServer() {
  if (server && server.child) {
    try { server.child.kill(); } catch (_) {}
    server = null;
  }
  refreshTray();
}

/** 把"声明了 dsh.bundle 的包"补进 profile 的 bundles 列表，返回新增依赖名。 */
function reconcileBundles(profileDir, beforeDeps) {
  const manifestPath = path.join(profileDir, 'package.json');
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch (_) { return []; }
  const afterDeps = Object.keys(manifest.dependencies || {});
  const added = afterDeps.filter((n) => beforeDeps.indexOf(n) < 0);
  const bundles = (manifest.dsh && manifest.dsh.profile && manifest.dsh.profile.bundles) || [];
  let changed = false;
  for (const name of added) {
    let declaresBundle = false;
    try {
      const pkg = JSON.parse(readFileSync(path.join(profileDir, 'node_modules', name, 'package.json'), 'utf8'));
      declaresBundle = !!(pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch);
    } catch (_) {}
    if (declaresBundle && bundles.indexOf(name) < 0) { bundles.push(name); changed = true; }
  }
  if (changed) {
    manifest.dsh = manifest.dsh || {};
    manifest.dsh.profile = manifest.dsh.profile || {};
    manifest.dsh.profile.bundles = bundles;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  }
  return added;
}

/** 解析某个插件包在 profile 里的 package.json（本地 → 共享 → App 闭包 依次回退）。 */
function resolveProfilePackageJson(profileDir, dataHome, name) {
  const rel = name.split('/');
  const dirs = [
    path.join(profileDir, 'node_modules', ...rel),
    path.join(dataHome, 'profiles', 'node_modules', ...rel),
    path.join(APP_ROOT, 'node_modules', ...rel)
  ];
  for (const dir of dirs) {
    const pj = path.join(dir, 'package.json');
    if (existsSync(pj)) {
      try { return JSON.parse(readFileSync(pj, 'utf8')); } catch (_) {}
    }
  }
  return null;
}

/** 判断某个包的（一层）依赖里是否声明了 dsh.client（前端界面）。 */
function hasClientDependency(profileDir, dataHome, pkg) {
  for (const dep of Object.keys(pkg.dependencies || {})) {
    const dp = resolveProfilePackageJson(profileDir, dataHome, dep);
    if (dp && dp.dsh && dp.dsh.client) return true;
  }
  return false;
}

/** 列出当前 profile 已安装的插件（bundles + dependencies），标注内置 / 是否有前端界面。 */
/** 列出已安装的扩展：插件（bundles+deps）、预设（.agent-presets）、技能（skills）。每个带 kind。 */
function listPlugins() {
  const manifest = readManifest();
  const dataHome = resolveDataHome(manifest);
  const profileDir = path.join(dataHome, 'profiles', manifest.profile || 'desktop');
  const out = [];

  // 1) 插件（bundles + dependencies）
  const manifestPath = path.join(profileDir, 'package.json');
  if (existsSync(manifestPath)) {
    let profilePkg;
    try { profilePkg = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch (_) { profilePkg = null; }
    if (profilePkg) {
      const BUILTIN = new Set(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']);
      const seen = new Set();
      const push = (name) => {
        if (seen.has(name)) return;
        seen.add(name);
        const entry = { name, id: name, kind: 'plugin', version: '', description: '', builtin: BUILTIN.has(name), bundle: false, hasClient: false };
        const pkg = resolveProfilePackageJson(profileDir, dataHome, name);
        if (pkg) {
          entry.version = pkg.version || '';
          entry.description = pkg.description || '';
          entry.bundle = !!(pkg.dsh && pkg.dsh.bundle);
          entry.hasClient = !!(pkg.dsh && pkg.dsh.client) || hasClientDependency(profileDir, dataHome, pkg);
        }
        out.push(entry);
      };
      for (const b of (profilePkg.dsh && profilePkg.dsh.profile && profilePkg.dsh.profile.bundles) || []) push(b);
      for (const d of Object.keys(profilePkg.dependencies || {})) push(d);
    }
  }

  // 2) 预设（.agent-presets/<id>/ 下含 preset.yml）
  const presetsDir = path.join(dataHome, '.agent-presets');
  let presetDirs = [];
  try { presetDirs = readdirSync(presetsDir); } catch (_) {}
  for (const id of presetDirs) {
    const dir = path.join(presetsDir, id);
    if (!existsSync(path.join(dir, 'preset.yml'))) continue;
    const entry = { name: id, id: id, kind: 'preset', version: '', description: '', builtin: false, bundle: false, hasClient: false };
    try {
      const yml = readFileSync(path.join(dir, 'preset.yml'), 'utf8');
      const nm = yml.match(/^\s*name:\s*(.+)$/m);
      const dm = yml.match(/^\s*description:\s*(.+)$/m);
      if (nm) entry.name = nm[1].trim();
      if (dm) entry.description = dm[1].trim();
    } catch (_) {}
    out.push(entry);
  }

  // 3) 技能（skills/<id>/ 下含 SKILL.md）
  const skillsDir = path.join(dataHome, 'skills');
  let skillDirs = [];
  try { skillDirs = readdirSync(skillsDir); } catch (_) {}
  for (const id of skillDirs) {
    const dir = path.join(skillsDir, id);
    if (!existsSync(path.join(dir, 'SKILL.md'))) continue;
    const entry = { name: id, id: id, kind: 'skill', version: '', description: '', builtin: false, bundle: false, hasClient: false };
    try {
      const md = readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
      const nm = md.match(/^\s*name:\s*(.+)$/m);
      const dm = md.match(/^\s*description:\s*(.+)$/m);
      if (nm) entry.name = nm[1].trim();
      if (dm) entry.description = dm[1].trim();
    } catch (_) {}
    out.push(entry);
  }

  return out;
}

/** 卸载一个扩展（插件/预设/技能）。返回 { ok, name, output, error }。 */
function uninstallPlugin(id, kind) {
  if (!id) return { ok: false, error: '未提供要删除的扩展 id' };
  const manifest = readManifest();
  const dataHome = resolveDataHome(manifest);
  const profileDir = path.join(dataHome, 'profiles', manifest.profile || 'desktop');

  // 预设 / 技能：直接删目录
  if (kind === 'preset') {
    const dir = path.join(dataHome, '.agent-presets', id);
    if (!existsSync(dir)) return { ok: false, error: '预设不存在：' + id };
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { return { ok: false, error: '删除失败：' + e.message }; }
    return { ok: true, name: id };
  }
  if (kind === 'skill') {
    const dir = path.join(dataHome, 'skills', id);
    if (!existsSync(dir)) return { ok: false, error: '技能不存在：' + id };
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { return { ok: false, error: '删除失败：' + e.message }; }
    return { ok: true, name: id };
  }

  // 插件：npm uninstall + 删 vendor + 自愈皮肤链接
  let output = '';
  try {
    output = execSync('npm uninstall ' + JSON.stringify(id) + ' --legacy-peer-deps --no-audit --no-fund --loglevel=error', {
      cwd: profileDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
    }).toString();
  } catch (_) { /* npm uninstall 失败也继续清理 */ }
  const vendorDir = path.join(profileDir, 'vendor', ...id.split('/'));
  try { rmSync(vendorDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) {}
  healActiveSkinJunction(profileDir, dataHome);
  return { ok: true, name: id, output: output.slice(-1000) };
}

/** 把插件目录复制到 profile/vendor 下（持久化，避免 npm 记 file: 指向临时目录），返回相对 profile 的路径。 */
function vendorPlugin(srcDir, profileDir) {
  let name;
  try { name = JSON.parse(readFileSync(path.join(srcDir, 'package.json'), 'utf8')).name; } catch (_) {}
  name = name || path.basename(srcDir);
  const destDir = path.join(profileDir, 'vendor', ...name.split('/'));
  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(path.dirname(destDir), { recursive: true });
  cpSync(srcDir, destDir, { recursive: true, force: true, dereference: true });
  return path.relative(profileDir, destDir).split(path.sep).join('/');
}

/** 检查插件是否是源码包（main/exports 指向的入口文件不存在，可能未构建）。返回警告文案或 null。 */
function checkBuilt(pluginDir) {
  let pkg;
  try { pkg = JSON.parse(readFileSync(path.join(pluginDir, 'package.json'), 'utf8')); } catch (_) { return null; }
  const main = pkg.main || (pkg.exports && (typeof pkg.exports === 'string' ? pkg.exports : (pkg.exports['.'] && (pkg.exports['.'].default || pkg.exports['.']))));
  if (main && !existsSync(path.join(pluginDir, main))) {
    return '警告：该插件是源码包（入口 ' + main + ' 不存在），可能需先构建（npm run build / tsdown）才能被 dsh 加载。';
  }
  return null;
}

/** 把任意字符串转成合法目录 id（^[a-z0-9][a-z0-9-]*$）。 */
function slugId(str) {
  let s = String(str || '').toLowerCase().trim();
  const scoped = s.match(/^@[^/]+\/(.+)$/);
  if (scoped) s = scoped[1];
  s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!s) s = 'ext';
  if (!/^[a-z0-9]/.test(s)) s = 'ext-' + s;
  return s;
}

/** 从目录向上找最近的 package.json 的 name（用于给预设/技能取名）。 */
function findEnclosingPackageName(dir) {
  let cur = dir;
  for (;;) {
    const pj = path.join(cur, 'package.json');
    if (existsSync(pj)) {
      try { const n = JSON.parse(readFileSync(pj, 'utf8')).name; if (n) return String(n); } catch (_) {}
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/** 递归扫描目录，分类出所有扩展（插件 / 预设 / 技能）。 */
function classifyExtensions(root, out) {
  out = out || { plugins: [], presets: [], skills: [] };
  let st;
  try { st = statSync(root); } catch (_) { return out; }
  if (!st.isDirectory()) return out;
  const pj = path.join(root, 'package.json');
  if (existsSync(pj)) {
    try {
      const pkg = JSON.parse(readFileSync(pj, 'utf8'));
      if (pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch) out.plugins.push(root);
    } catch (_) {}
  }
  if (existsSync(path.join(root, 'preset.yml')) && existsSync(path.join(root, 'agent.cordis.yml'))) out.presets.push(root);
  if (existsSync(path.join(root, 'SKILL.md'))) out.skills.push(root);
  let entries;
  try { entries = readdirSync(root); } catch (_) { return out; }
  for (const name of entries) {
    if (name === 'node_modules' || name === '.git') continue;
    classifyExtensions(path.join(root, name), out);
  }
  return out;
}

/** 复制一个预设到 data/.agent-presets/<id>（dsh 启动时自动发现）。 */
function installPreset(dir, dataHome) {
  const id = slugId(findEnclosingPackageName(dir) || path.basename(dir));
  const dest = path.join(dataHome, '.agent-presets', id);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(dir, dest, { recursive: true, force: true, dereference: true });
  return id;
}

/** 复制一个技能到 data/skills/<id>（dsh 启动时自动发现）。 */
function installSkill(dir, dataHome) {
  const id = slugId(findEnclosingPackageName(dir) || path.basename(dir));
  const dest = path.join(dataHome, 'skills', id);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(dir, dest, { recursive: true, force: true, dereference: true });
  return id;
}

/** 统一安装：识别目录里的插件/预设/技能，装到各自正确位置。 */
function installAllExtensions(rootDir, profileDir, dataHome) {
  let beforeDeps = [];
  try { beforeDeps = Object.keys(JSON.parse(readFileSync(path.join(profileDir, 'package.json'), 'utf8')).dependencies || {}); } catch (_) {}

  const found = classifyExtensions(rootDir);
  const plugins = [], presets = [], skills = [], errors = [];
  let outAll = '';

  for (const dir of found.plugins) {
    const relVendor = vendorPlugin(dir, profileDir);
    try {
      outAll += execSync('npm install ' + JSON.stringify(relVendor) + ' --legacy-peer-deps --no-audit --no-fund --loglevel=error', { cwd: profileDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000 }).toString() + '\n';
      try { plugins.push(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).name || path.basename(dir)); } catch (_) { plugins.push(path.basename(dir)); }
      const warn = checkBuilt(dir);
      if (warn) errors.push(warn);
    } catch (e) {
      errors.push('插件安装失败 ' + path.basename(dir) + '：' + String((e && e.stderr) || (e && e.stdout) || (e && e.message) || e).slice(-400));
    }
  }
  for (const dir of found.presets) {
    try { presets.push(installPreset(dir, dataHome)); } catch (e) { errors.push('预设复制失败：' + e.message); }
  }
  for (const dir of found.skills) {
    try { skills.push(installSkill(dir, dataHome)); } catch (e) { errors.push('技能复制失败：' + e.message); }
  }

  const added = reconcileBundles(profileDir, beforeDeps);
  // 插件安装会触发 npm 剪掉皮肤中心的 junction，这里重建活动皮肤的 junction
  healActiveSkinJunction(profileDir, dataHome);
  const labels = [];
  if (plugins.length) labels.push('插件：' + plugins.join('、'));
  if (presets.length) labels.push('预设：' + presets.join('、'));
  if (skills.length) labels.push('技能：' + skills.join('、'));
  return {
    ok: plugins.length + presets.length + skills.length > 0,
    packageName: labels.join('；') || (errors.length ? '未识别到扩展' : '未找到可安装内容'),
    output: (outAll + (added.length ? '\n已加入 bundles：' + added.join('、') : '') + (errors.length ? '\n' + errors.join('\n') : '')).slice(-2000)
  };
}

/** 修复活动皮肤的 junction：npm install 会剪掉皮肤中心的 junction，这里按 cordis.patch.yml 重建回来。 */
function healActiveSkinJunction(profileDir, dataHome) {
  const homePatch = path.join(dataHome, 'cordis.patch.yml');
  if (!existsSync(homePatch)) return;
  let content;
  try { content = readFileSync(homePatch, 'utf8'); } catch (_) { return; }
  const re = /name: '@linxin666\/dsh-client-ui-skin-([a-z0-9-]+)'/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const skinId = m[1];
    const src = path.join(profileDir, 'node_modules', '@linxin666', 'dsh-skins', 'skins', skinId);
    const link = path.join(profileDir, 'node_modules', '@linxin666', 'dsh-client-ui-skin-' + skinId);
    if (!existsSync(src) || existsSync(link)) continue;
    mkdirSync(path.dirname(link), { recursive: true });
    try { symlinkSync(src, link, 'junction'); } catch (_) {}
  }
}

/** 安装本地插件包（.tgz/.zip，可含插件/预设/技能）到 desktop profile。返回 { ok, packageName, output, error }。 */
function installPlugin(filePath) {
  if (!filePath) return { ok: false, error: '未提供文件路径' };
  const ext = path.extname(String(filePath)).toLowerCase();
  if (ext !== '.tgz' && ext !== '.zip') return { ok: false, error: '只支持 .tgz 或 .zip 插件包，收到：' + ext };
  if (!existsSync(filePath)) return { ok: false, error: '文件不存在：' + filePath };

  const manifest = readManifest();
  const dataHome = resolveDataHome(manifest);
  const profileDir = path.join(dataHome, 'profiles', manifest.profile || 'desktop');
  ensureFirstRun(dataHome, manifest, BOOTSTRAP_DIR);

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'dsh-ext-'));
  try {
    execSync('tar -xf ' + JSON.stringify(filePath) + ' -C ' + JSON.stringify(tmpRoot), { stdio: 'ignore' });
  } catch (_) {
    try { rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: '解压失败：该文件可能不是有效的归档' };
  }

  const result = installAllExtensions(tmpRoot, profileDir, dataHome);
  try { rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
  return result;
}

/** 规范化用户输入：把 gh repo clone / git clone 命令、owner/repo 短写转成 npm 能识别的 git 地址。 */
function normalizeInstallSpec(spec) {
  let s = String(spec || '').trim();
  const lookedLikeClone = /^(gh\s+repo\s+clone|git\s+clone)\s+/i.test(s);
  s = s.replace(/^(?:gh\s+repo\s+clone|git\s+clone)\s+/i, '').trim();
  s = s.replace(/\s+--\S+.*$/, '').trim();
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s) && s.charAt(0) !== '@') {
    return { spec: 'github:' + s, lookedLikeClone };
  }
  if (/^https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s)) {
    return { spec: s.replace(/\/+$/, '') + '.git', lookedLikeClone };
  }
  return { spec: s, lookedLikeClone };
}

/** 判断 spec 是否是 git 仓库地址（github:/gitlab:/https/git+ssh/…）。 */
function isGitSpec(spec) {
  return /^github:|^gitlab:|^bitbucket:|^git\+/.test(spec) || /^(https?|git|ssh):\/\//.test(spec) || /\.git$/.test(spec);
}

/** 用 git clone --recursive 克隆仓库并安装其中的 dsh 插件（支持子模块套件）。 */
function installGitSuite(gitUrl, profileDir, dataHome) {
  let resolved = gitUrl;
  if (resolved.startsWith('github:')) resolved = 'https://github.com/' + resolved.slice(7) + '.git';
  else if (resolved.startsWith('gitlab:')) resolved = 'https://gitlab.com/' + resolved.slice(7) + '.git';
  else if (resolved.startsWith('bitbucket:')) resolved = 'https://bitbucket.org/' + resolved.slice(10) + '.git';
  else if (resolved.startsWith('git+')) resolved = resolved.slice(4);

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-git-'));
  const cleanup = () => { try { rmSync(tmp, { recursive: true, force: true }); } catch (_) {} };

  try {
    execSync('git clone --recursive ' + JSON.stringify(resolved) + ' ' + JSON.stringify(tmp), {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 300000
    });
  } catch (e) {
    cleanup();
    const d = String((e && e.stderr) || (e && e.message) || e);
    const isGitMissing = /ENOENT|not recognized|不是内部/.test(d);
    return { ok: false, error: (isGitMissing ? '未检测到 git 命令，无法递归克隆。' : 'git 克隆失败：') + d.slice(-800) };
  }

  const result = installAllExtensions(tmp, profileDir, dataHome);
  cleanup();
  if (result.ok) return result;
  return { ok: false, error: (result.output && result.output.trim() ? result.output : '该 git 仓库里没有可安装的 dsh 扩展（插件 / 预设 / 技能）。') };
}

/** 按 npm 包名 / git 地址安装插件到 desktop profile。 */
function installPackage(spec) {
  const normalized = normalizeInstallSpec(String(spec || '').trim());
  spec = normalized.spec;
  if (!spec) return { ok: false, error: '请输入 npm 包名或 git 地址' };

  const manifest = readManifest();
  const dataHome = resolveDataHome(manifest);
  const profileDir = path.join(dataHome, 'profiles', manifest.profile || 'desktop');
  ensureFirstRun(dataHome, manifest, BOOTSTRAP_DIR);

  // git 仓库：直接 git clone --recursive + 统一分类安装（插件/预设/技能）
  if (isGitSpec(spec)) {
    return installGitSuite(spec, profileDir, dataHome);
  }

  // npm 包名：npm install
  let beforeDeps = [];
  try {
    beforeDeps = Object.keys(JSON.parse(readFileSync(path.join(profileDir, 'package.json'), 'utf8')).dependencies || {});
  } catch (_) {}

  let output = '';
  try {
    output = execSync('npm install ' + JSON.stringify(spec) + ' --legacy-peer-deps --no-audit --no-fund --loglevel=error', {
      cwd: profileDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).toString();
  } catch (e) {
    const detail = ((e && e.stderr) || (e && e.stdout) || '').toString();
    return { ok: false, error: (detail || String((e && e.message) || e)).slice(-2000) };
  }

  const added = reconcileBundles(profileDir, beforeDeps);
  return { ok: true, packageName: added[0] || spec, output: output.slice(-2000) };
}

// ---- IPC - 右栏功能 ----
ipcMain.handle('plugin:pick-file', async () => {
  const win = (server && server.win) || BrowserWindow.getFocusedWindow();
  const opts = {
    title: '选择插件包',
    properties: ['openFile'],
    filters: [{ name: '插件包', extensions: ['tgz', 'zip'] }]
  };
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return res.canceled ? null : res.filePaths[0];
});
ipcMain.handle('plugin:install', async (_e, filePath) => installPlugin(filePath));
ipcMain.handle('plugin:install-package', async (_e, spec) => installPackage(spec));
ipcMain.handle('plugin:list', async () => listPlugins());
ipcMain.handle('plugin:uninstall', async (_e, payload) => uninstallPlugin(payload && payload.id, payload && payload.kind));
ipcMain.handle('app:get-info', async () => ({
  appVersion: readManifest().appVersion || '0.1.0',
  dataHome: server && server.dataHome ? server.dataHome : resolveDataHome(readManifest())
}));
ipcMain.handle('close:decision', async (_e, payload) => {
  closeDialogOpen = false;
  const win = (server && server.win) || BrowserWindow.getFocusedWindow();
  const action = payload && payload.action;
  const remember = !!(payload && payload.remember);
  if (action === 'tray') {
    if (remember) { closeAction = 'tray'; saveDesktopConfig(); }
    if (win && !win.isDestroyed()) win.hide();
  } else if (action === 'quit') {
    if (remember) { closeAction = 'quit'; saveDesktopConfig(); }
    quitApp();
  }
  return { ok: true };
});

/** 恢复并聚焦主窗口（托盘/二次启动用）。 */
function showWindow() {
  if (server && server.win) {
    if (server.win.isMinimized()) server.win.restore();
    server.win.show();
    server.win.focus();
  }
}

/** 真正退出（区别于关窗隐藏到托盘）。 */
function quitApp() {
  quitting = true;
  app.quit();
}

/** dsh 侧车状态文本。 */
function dshStatusText() {
  if (!server) return '未启动';
  if (server.url) return '运行中';
  return '启动中';
}

/** 重建托盘菜单 + tooltip，反映最新状态。 */
function refreshTray() {
  if (!tray) return;
  const status = dshStatusText();
  const url = status === '运行中' && server && server.url ? server.url : '—';
  const dataDir = server && server.dataHome ? server.dataHome : '—';
  const appVer = readManifest().appVersion || '0.1.0';
  const menu = Menu.buildFromTemplate([
    { label: 'DSH Desktop v' + appVer, enabled: false },
    { type: 'separator' },
    { label: '服务：' + status + (status === '运行中' ? ' · ' + url : ''), enabled: false },
    { label: '数据目录：' + dataDir, enabled: false },
    { type: 'separator' },
    { label: '打开 DSH Desktop', click: () => showWindow() },
    { type: 'separator' },
    { label: '开机自启动：' + (autoStart ? '开' : '关'), click: () => toggleAutoStart() },
    {
      label: '关闭行为',
      submenu: [
        { label: '关闭时询问', type: 'radio', checked: closeAction === 'ask', click: () => setCloseAction('ask') },
        { label: '最小化到托盘', type: 'radio', checked: closeAction === 'tray', click: () => setCloseAction('tray') },
        { label: '直接退出', type: 'radio', checked: closeAction === 'quit', click: () => setCloseAction('quit') }
      ]
    },
    {
      label: '图标颜色',
      submenu: [
        { label: '自动（随系统深浅色）', type: 'radio', checked: iconColor === 'auto', click: () => setIconColor('auto') },
        ...ICON_COLORS.map((c) => ({ label: c.label, type: 'radio', checked: iconColor === c.name, click: () => setIconColor(c.name) }))
      ]
    },
    { type: 'separator' },
    { label: '退出', click: () => quitApp() }
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip('DSH Desktop — 服务' + status + (status === '运行中' && server && server.url ? ' · ' + server.url : ''));
}

/** 切换开机自启并刷新状态。 */
function toggleAutoStart() {
  autoStart = !autoStart;
  // 便携应用：按当前 exe 路径注册；移动文件夹后需重新切换一次
  app.setLoginItemSettings({ openAtLogin: autoStart, path: process.execPath });
  refreshTray();
}

/** 创建托盘：状态 + 打开窗口 / 开机自启开关 / 退出。 */
function createTray() {
  let icon = nativeImage.createFromPath(path.join(iconDir(resolveIconColor()), 'tray.png'));
  if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(APP_ROOT, 'resources', 'tray.png'));
  if (icon.isEmpty()) icon = nativeImage.createEmpty();
  tray = new Tray(icon);
  autoStart = app.getLoginItemSettings().openAtLogin;
  refreshTray();
  tray.on('click', () => showWindow());
}

/** 桌面 App 自身配置（独立于 dsh 的 settings.yaml），存于数据目录。 */
function desktopConfigPath() {
  return path.join(resolveDataHome(readManifest()), 'desktop-config.json');
}

function loadDesktopConfig() {
  try {
    const cfg = JSON.parse(readFileSync(desktopConfigPath(), 'utf8'));
    if (cfg.closeAction === 'tray' || cfg.closeAction === 'quit') closeAction = cfg.closeAction;
    if (cfg.iconColor) iconColor = cfg.iconColor;
  } catch (_) {}
}

function saveDesktopConfig() {
  try {
    const p = desktopConfigPath();
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify({ closeAction, iconColor }, null, 2) + '\n');
  } catch (_) {}
}

/** 切换关闭行为（托盘菜单用），并持久化。 */
function setCloseAction(action) {
  closeAction = action;
  saveDesktopConfig();
  refreshTray();
}

/** 图标颜色目录。 */
function iconDir(color) {
  return path.join(APP_ROOT, 'resources', 'icons', color);
}

/** 实际图标颜色：auto 随系统深浅色（深色->白、浅色->黑），否则用配置色。 */
function resolveIconColor() {
  if (iconColor === 'auto') return nativeTheme.shouldUseDarkColors ? 'white' : 'black';
  return iconColor;
}

/** 窗口图标路径（带兜底）。 */
function windowIconPath() {
  const p = path.join(iconDir(resolveIconColor()), 'icon.png');
  return existsSync(p) ? p : path.join(APP_ROOT, 'resources', 'icon.png');
}

/** 按当前颜色刷新托盘与窗口图标。 */
function applyIcons() {
  const dir = iconDir(resolveIconColor());
  if (tray) {
    const p = path.join(dir, 'tray.png');
    if (existsSync(p)) tray.setImage(nativeImage.createFromPath(p));
  }
  if (server && server.win) {
    const p = path.join(dir, 'icon.png');
    if (existsSync(p)) server.win.setIcon(nativeImage.createFromPath(p));
  }
}

/** 把颜色注入网页 GUI 的品牌元素（左上角鲸鱼 + deepseek 字样）。auto 时不注入，交给 GUI 自身主题。 */
function applyBrandCss() {
  const wc = server && server.win ? server.win.webContents : null;
  if (!wc) return;
  if (brandCssKey !== null) {
    try { wc.removeInsertedCSS(brandCssKey); } catch (_) {}
    brandCssKey = null;
  }
  if (iconColor !== 'auto') {
    const hex = ICON_COLOR_HEX[iconColor];
    if (hex) {
      // FishLogo(鲸鱼) 与 BrandWordmark(deepseek) 均用 currentColor，覆盖其容器 color 即可
      brandCssKey = wc.insertCSS('.hHd-Xa_brand,.hHd-Xa_railFish{color:' + hex + '!important}');
    }
  }
}

/** 注入右侧功能栏（CSS + JS）到网页 GUI。 */
function injectRightBar() {
  const wc = server && server.win ? server.win.webContents : null;
  if (!wc) return;
  try {
    const css = readFileSync(path.join(APP_ROOT, 'resources', 'rightbar.css'), 'utf8');
    const js = readFileSync(path.join(APP_ROOT, 'resources', 'rightbar.js'), 'utf8');
    wc.insertCSS(css);
    wc.executeJavaScript(js);
  } catch (_) {}
}

/** 切换图标颜色（托盘菜单用），持久化并即时生效（托盘/窗口图标 + 网页内部品牌色）。 */
function setIconColor(color) {
  iconColor = color;
  saveDesktopConfig();
  applyIcons();
  applyBrandCss();
  refreshTray();
}

/** 关窗弹窗：询问最小化到托盘还是直接退出；可选"记住我的选择"（鲸歌风格自绘）。 */
function handleClose(win) {
  if (closeAction === 'tray') { win.hide(); return; }
  if (closeAction === 'quit') { quitApp(); return; }
  if (closeDialogOpen) return;
  closeDialogOpen = true;
  showCloseDialog(win);
}

/** 在网页内注入并显示鲸歌风格关闭弹窗；失败则回退到原生弹窗。 */
function showCloseDialog(win) {
  if (!win || win.isDestroyed()) { closeDialogOpen = false; return; }
  const wc = win.webContents;
  try {
    const css = readFileSync(path.join(APP_ROOT, 'resources', 'close-dialog.css'), 'utf8');
    const js = readFileSync(path.join(APP_ROOT, 'resources', 'close-dialog.js'), 'utf8');
    wc.insertCSS(css);
    wc.executeJavaScript(js).then(() => {
      wc.executeJavaScript('if (window.__DSHShowCloseDialog) window.__DSHShowCloseDialog()').catch(() => {});
    }).catch(() => { fallbackCloseDialog(win); });
  } catch (_) {
    fallbackCloseDialog(win);
  }
}

/** 原生关闭弹窗（网页不可用时的兜底）。 */
function fallbackCloseDialog(win) {
  dialog.showMessageBox(win, {
    type: 'question',
    title: '关闭 DSH Desktop',
    message: '关闭窗口时你想要：',
    detail: '「最小化到托盘」会让 DSH 服务继续在后台运行，可从托盘图标恢复窗口。',
    buttons: ['最小化到托盘', '直接退出', '取消'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    checkboxLabel: '记住我的选择，下次不再询问',
    checkboxChecked: false
  }).then((result) => {
    closeDialogOpen = false;
    if (result.response === 0) {
      if (result.checkboxChecked) { closeAction = 'tray'; saveDesktopConfig(); }
      win.hide();
    } else if (result.response === 1) {
      if (result.checkboxChecked) { closeAction = 'quit'; saveDesktopConfig(); }
      quitApp();
    }
  });
}

// 单实例锁：双击第二下只聚焦已有窗口，避免拉起多个服务。
// 单实例锁：尽量只跑一个实例；拿不到锁（可能残留）也照常启动，避免锁卡死导致无法启动。
const gotLock = app.requestSingleInstanceLock();
if (gotLock) {
  app.on('second-instance', () => showWindow());
}

app.whenReady().then(async () => {
  loadDesktopConfig();

  // 系统深浅色切换时，若图标颜色为 auto 则自动换色
  nativeTheme.on('updated', () => {
    if (iconColor === 'auto') applyIcons();
  });

  // 先开窗显示"正在启动"，避免慢启动时一片空白
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 720,
    minHeight: 480,
    title: 'DSH Desktop',
    icon: windowIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(APP_ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  server = { win };
  // 页面加载/重载后重新注入品牌色（避免手动刷新后丢失）
  win.webContents.on('did-finish-load', () => {
    if (guiLoaded) { applyBrandCss(); injectRightBar(); }
  });
  win.loadFile(path.join(APP_ROOT, 'resources', 'loading.html'), { query: { color: resolveIconColor() } });

  // 关窗弹窗：最小化到托盘 / 直接退出 / 取消（可选记住选择）
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      handleClose(win);
    }
  });

  createTray();

  try {
    const s = await startServer();
    server = { child: s.child, url: s.url, stderrPath: s.stderrPath, win, dataHome: s.dataHome };
    console.log('[dsh-desktop] serving ' + s.url + ' (data: ' + s.dataHome + ')');
    refreshTray();
    await win.loadURL(s.url);
    guiLoaded = true;
    applyBrandCss();
    injectRightBar();

    if (SMOKE_MODE) {
      console.log('[dsh-desktop] smoke: loaded ' + s.url + ', exiting');
      setTimeout(() => quitApp(), 500);
    }
  } catch (err) {
    let detail = String((err && err.message) || err);
    if (server && server.stderrPath && existsSync(server.stderrPath)) {
      try { detail += '\n\n--- dsh stderr ---\n' + readFileSync(server.stderrPath, 'utf8').slice(-4000); } catch (_) {}
    }
    console.error('[dsh-desktop] 启动失败:', err);
    if (app.isReady()) {
      dialog.showErrorBox('DSH Desktop 启动失败', detail);
    }
    app.quit();
  }
});

app.on('window-all-closed', () => {
  stopServer();
  if (process.platform !== 'darwin') quitApp();
});

app.on('before-quit', () => { quitting = true; stopServer(); });
process.on('exit', () => stopServer());
