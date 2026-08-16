'use strict';
// 沙箱 preload：只暴露最小化的 IPC 桥给右栏注入脚本使用。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dshDesktop', {
  // 打开文件选择框，返回插件包路径（取消返回 null）
  pickPluginFile: () => ipcRenderer.invoke('plugin:pick-file'),
  // 安装一个本地插件包（.tgz/.zip），返回 { ok, packageName, output, error }
  installPlugin: (filePath) => ipcRenderer.invoke('plugin:install', filePath),
  // 按 npm 包名 / git 地址安装，返回同上
  installPackage: (spec) => ipcRenderer.invoke('plugin:install-package', spec),
  // 列出当前 profile 已安装的插件（bundles + dependencies）
  listPlugins: () => ipcRenderer.invoke('plugin:list'),
  // 卸载一个扩展：{ id, kind: 'plugin'|'preset'|'skill' }
  uninstallPlugin: (id, kind) => ipcRenderer.invoke('plugin:uninstall', { id, kind }),
  // 关闭弹窗的决策：{ action: 'tray'|'quit'|'cancel', remember: boolean }
  closeDecision: (payload) => ipcRenderer.invoke('close:decision', payload),
  // 读取 App 状态（版本、数据目录等，供右栏展示）
  getAppInfo: () => ipcRenderer.invoke('app:get-info')
});
