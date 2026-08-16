(function () {
  'use strict';
  if (window.__dshRightBarInjected) return;
  window.__dshRightBarInjected = true;

  var registry = [];
  var activeId = null;

  var bar = document.createElement('div');
  bar.className = 'dsh-rb-bar';
  var panel = document.createElement('div');
  panel.className = 'dsh-rb-panel';
  document.body.appendChild(bar);
  document.body.appendChild(panel);

  function setActive(id) {
    activeId = id;
    var btns = bar.querySelectorAll('.dsh-rb-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('dsh-rb-active', btns[i].dataset.id === id);
    }
    if (id) {
      panel.classList.add('dsh-rb-panel-open');
    } else {
      panel.classList.remove('dsh-rb-panel-open');
      panel.innerHTML = '';
    }
  }

  function toggle(plugin) {
    if (activeId === plugin.id) { setActive(null); return; }
    panel.innerHTML = '';
    setActive(plugin.id);
    plugin.render(panel);
  }

  function register(plugin) {
    registry.push(plugin);
    var btn = document.createElement('button');
    btn.className = 'dsh-rb-btn';
    btn.dataset.id = plugin.id;
    btn.title = plugin.title;
    btn.innerHTML = plugin.icon;
    btn.addEventListener('click', function () { toggle(plugin); });
    bar.appendChild(btn);
  }

  // 宿主 API：后续新功能只需 register({ id, icon, title, render, group? })
  window.DSHRightBar = {
    register: register,
    open: function (id) {
      for (var i = 0; i < registry.length; i++) {
        if (registry[i].id === id) { toggle(registry[i]); return; }
      }
    },
    close: function () { setActive(null); }
  };
  // ===== 通用工具：HTML 转义 =====
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // ===== 鲸歌风格弹窗（复用侧边栏视觉） =====
  var popup = document.createElement('div');
  popup.className = 'dsh-rb-popup';
  popup.innerHTML = ''
    + '<div class="dsh-rb-popup-mask"></div>'
    + '<div class="dsh-rb-popup-box">'
    +   '<button class="dsh-rb-popup-close" title="关闭">×</button>'
    +   '<div class="dsh-rb-popup-body"></div>'
    + '</div>';
  document.body.appendChild(popup);

  function closePopup() {
    popup.classList.remove('dsh-rb-popup-open');
    popup.querySelector('.dsh-rb-popup-body').innerHTML = '';
  }
  function openPopup(renderFn) {
    popup.querySelector('.dsh-rb-popup-body').innerHTML = '';
    popup.classList.add('dsh-rb-popup-open');
    if (typeof renderFn === 'function') renderFn(popup.querySelector('.dsh-rb-popup-body'));
  }
  popup.querySelector('.dsh-rb-popup-mask').addEventListener('click', closePopup);
  popup.querySelector('.dsh-rb-popup-close').addEventListener('click', closePopup);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePopup(); });

  // ===== 右键菜单 =====
  var ctxMenu = document.createElement('div');
  ctxMenu.className = 'dsh-rb-menu';
  document.body.appendChild(ctxMenu);
  function closeContextMenu() { ctxMenu.classList.remove('dsh-rb-menu-open'); }
  function showContextMenu(x, y, items) {
    ctxMenu.innerHTML = '';
    for (var i = 0; i < items.length; i++) {
      (function (item) {
        var btn = document.createElement('button');
        btn.className = 'dsh-rb-menu-item';
        btn.textContent = item.label;
        btn.addEventListener('click', function () { closeContextMenu(); item.onClick(); });
        ctxMenu.appendChild(btn);
      })(items[i]);
    }
    ctxMenu.classList.add('dsh-rb-menu-open');
    ctxMenu.style.left = x + 'px';
    ctxMenu.style.top = y + 'px';
  }
  document.addEventListener('click', closeContextMenu);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeContextMenu(); });

  // ===== 删除扩展（确认 + 状态） =====
  var reloadInstalled = null;
  function confirmUninstall(plugin) {
    openPopup(function (body) {
      body.innerHTML = ''
        + '<div class="dsh-rb-head">删除扩展</div>'
        + '<div class="dsh-rb-body">'
        + '  <p class="dsh-rb-hint">确定要删除 <b>' + esc(plugin.name) + '</b> 吗？</p>'
        + '  <div class="dsh-rb-status" id="dsh-rb-un-status"></div>'
        + '  <button class="dsh-rb-primary dsh-rb-danger" id="dsh-rb-un-confirm">删除</button>'
        + '  <button class="dsh-rb-primary dsh-rb-ghost" id="dsh-rb-un-cancel">取消</button>'
        + '</div>';
      var status = body.querySelector('#dsh-rb-un-status');
      body.querySelector('#dsh-rb-un-cancel').addEventListener('click', closePopup);
      body.querySelector('#dsh-rb-un-confirm').addEventListener('click', async function () {
        status.textContent = '正在删除 ' + plugin.name + ' …';
        try {
          var res = await window.dshDesktop.uninstallPlugin(plugin.id, plugin.kind);
          if (res && res.ok) {
            status.textContent = '已删除：' + (res.name || plugin.name) + (res.output ? '\n\n' + res.output : '');
            setTimeout(function () { closePopup(); if (reloadInstalled) reloadInstalled(); }, 900);
          } else {
            status.textContent = '删除失败：' + (res && res.error ? res.error : '未知错误');
          }
        } catch (e) {
          status.textContent = '删除异常：' + (e && e.message ? e.message : e);
        }
      });
    });
  }

  // ===== 插件视图适配注册表 =====
  var pluginViews = {};
  window.DSHRightBar.registerPluginView = function (name, renderFn) { pluginViews[name] = renderFn; };

  function openPluginPopup(plugin) {
    var renderFn = pluginViews[plugin.name];
    if (renderFn) { openPopup(renderFn); return; }
    openPopup(function (body) {
      body.innerHTML = ''
        + '<div class="dsh-rb-head">' + esc(plugin.name) + '</div>'
        + '<div class="dsh-rb-body">'
        + '  <p class="dsh-rb-hint">该插件暂未做可视化适配，可在 dsh 官方设置页查看它的内容。</p>'
        + '  <button class="dsh-rb-primary" id="dsh-rb-goto-settings">在设置中打开</button>'
        + '</div>';
      body.querySelector('#dsh-rb-goto-settings').addEventListener('click', function () { closePopup(); openSettingsPlugins(); });
    });
  }

  // ===== 适配：皮肤中心（鲸歌风格弹窗） =====
  var SKINS = [
    { id: 'qq98', name: 'QQ2008 怀旧版', tagline: '水晶蓝桌面 · 玻璃深蓝标题栏 · 戴围巾企鹅', accent: '#2b7cd9' },
    { id: 'ths', name: '同花顺风格', tagline: '品牌红标题栏 · 实时行情状态栏 · 灰蓝数据终端', accent: '#e60012' },
    { id: 'xp', name: 'Windows XP (Luna)', tagline: 'Luna 蓝窗口条 · 绿色开始按钮 · Bliss 蓝天桌面', accent: '#316ac5' },
    { id: 'blue-fantasy', name: '蓝色幻想', tagline: '鲸鱼插画背景 · periwinkle 靛蓝调色板 · 半透明面板', accent: '#4a5fa8' },
    { id: 'dragon-heir', name: '龙的传人', tagline: '不屈龙魂 · 万里长城双主题 · 朱砂龙印', accent: '#c3272b' },
    { id: 'minecraft', name: 'Minecraft 方块世界', tagline: '动态全景天空盒 · 方块按钮 · 告示牌输入框', accent: '#7cbd4b' },
    { id: 'whale-song', name: '鲸吟', tagline: '深海鲸语女神背景 · 冰蓝海洋调色板 · 金色细线点缀', accent: '#4d8fd4' },
    { id: 'trading', name: '交易终端', tagline: '实时行情跑马灯 · 长桥港美股行情 · 红涨绿跌', accent: '#f23645' },
    { id: 'miku', name: '初音未来 · 电子歌姬', tagline: '蓝紫双马尾 · 01 编号 · 音符波形 · 电子歌姬主题', accent: '#2e9bff' }
  ];

  function renderSkinCenter(body) {
    body.innerHTML = ''
      + '<div class="dsh-rb-head">皮肤中心 <span class="dsh-rb-badge dsh-rb-badge-interactive">9</span></div>'
      + '<div class="dsh-rb-body">'
      + '  <div class="dsh-rb-status" id="dsh-rb-sc-status">正在读取当前皮肤…</div>'
      + '  <div class="dsh-rb-sc-list" id="dsh-rb-sc-list"></div>'
      + '</div>';
    var list = body.querySelector('#dsh-rb-sc-list');
    var status = body.querySelector('#dsh-rb-sc-status');

    function row(skin, active) {
      var isActive = (skin.id === 'official' && active === 'none') || (skin.id !== 'official' && active === skin.id);
      return '<div class="dsh-rb-skin' + (isActive ? ' dsh-rb-skin-active' : '') + '">'
        + '<div class="dsh-rb-skin-swatch" style="background:' + skin.accent + '"></div>'
        + '<div class="dsh-rb-skin-main">'
        +   '<div class="dsh-rb-skin-name">' + esc(skin.name) + (isActive ? ' <span class="dsh-rb-skin-cur">当前</span>' : '') + '</div>'
        +   '<div class="dsh-rb-skin-tagline">' + esc(skin.tagline) + '</div>'
        + '</div>'
        + '<button class="dsh-rb-primary dsh-rb-skin-apply" data-id="' + esc(skin.id) + '"' + (isActive ? ' disabled' : '') + '>' + (isActive ? '已应用' : '应用') + '</button>'
        + '</div>';
    }

    function renderList(active) {
      var h = row({ id: 'official', name: '官方默认', tagline: '恢复官方外观（无背景插画）', accent: '#849abb' }, active);
      for (var i = 0; i < SKINS.length; i++) h += row(SKINS[i], active);
      list.innerHTML = h;
      var btns = list.querySelectorAll('.dsh-rb-skin-apply');
      for (var j = 0; j < btns.length; j++) {
        btns[j].addEventListener('click', function () {
          applySkin(this.getAttribute('data-id'), active);
        });
      }
    }

    function applySkin(id, active) {
      status.textContent = '正在应用 ' + id + ' …';
      var payload = id === 'official' ? { official: true } : { skin: id };
      fetch('/api/skin-center/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      }).then(function (r) { return r.json().catch(function () { return {}; }); })
        .then(function (p) {
          if (!(p && p.ok)) {
            status.textContent = '应用失败：' + (p && p.error ? p.error : '未知错误');
            renderList(active);
            return;
          }
          status.textContent = '已写入配置，等待生效…';
          var expected = id === 'official' ? 'none' : id;
          var tries = 0;
          function poll() {
            fetch('/api/skin-center/state').then(function (r2) { return r2.json(); }).then(function (s) {
              if (s && s.active === expected) {
                status.textContent = '已应用，正在刷新页面…';
                setTimeout(function () { location.reload(); }, 300);
              } else if (++tries < 30) {
                setTimeout(poll, 300);
              } else {
                status.textContent = '已写入配置，但尚未生效，请手动刷新页面。';
              }
            }).catch(function () { if (++tries < 30) setTimeout(poll, 300); });
          }
          poll();
        })
        .catch(function (e) {
          status.textContent = '应用异常：' + (e && e.message ? e.message : e);
          renderList(active);
        });
    }

    fetch('/api/skin-center/state').then(function (r) { return r.json(); }).then(function (p) {
      var active = (p && p.active) ? p.active : 'none';
      status.textContent = active === 'none' ? '当前皮肤：官方默认' : '当前皮肤：' + active;
      renderList(active);
    }).catch(function () {
      status.textContent = '读取当前皮肤失败';
      renderList('none');
    });
  }

  window.DSHRightBar.registerPluginView('@linxin666/dsh-skins', renderSkinCenter);
  window.DSHRightBar.registerPluginView('@linxin666/dsh-client-ui-skin-center', renderSkinCenter);


  // ===== 跳转 dsh 原生「设置 → 插件」页（复用原生渲染） =====
  function openSettingsPlugins() {
    var anchor = document.querySelector('[data-slot="settings.trigger"]');
    var btn = anchor ? anchor.closest('button') : null;
    if (!btn) return false;
    btn.click();
    var tries = 0;
    function pick() {
      var dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
      if (!dialog) { if (++tries < 20) setTimeout(pick, 120); return; }
      var cells = dialog.querySelectorAll('nav button');
      for (var i = 0; i < cells.length; i++) {
        var txt = (cells[i].textContent || '').trim();
        if (txt === '插件' || txt.toLowerCase() === 'plugins') { cells[i].click(); return; }
      }
      if (++tries < 20) setTimeout(pick, 120);
    }
    setTimeout(pick, 120);
    return true;
  }

  // ===== 插件 1：一键安装插件 =====
  register({
    id: 'install-plugin',
    title: '安装插件',
    group: 'extensions',
    icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 21h16"/></svg>',
    render: function (el) {
      el.innerHTML = ''
        + '<div class="dsh-rb-head">安装插件</div>'
        + '<div class="dsh-rb-body">'
        + '  <p class="dsh-rb-hint">输入 npm 包名，或 git 地址（github:owner/repo、https://...git 或 gh repo clone owner/repo），或选本地 .tgz / .zip。</p>'
        + '  <input class="dsh-rb-input" id="dsh-rb-pkg" placeholder="npm 包名 / github:owner/repo / https://...git">'
        + '  <button class="dsh-rb-primary" id="dsh-rb-npm">从 npm / git 安装</button>'
        + '  <div class="dsh-rb-divider">或</div>'
        + '  <button class="dsh-rb-primary dsh-rb-ghost" id="dsh-rb-pick">选择本地插件文件</button>'
        + '  <div class="dsh-rb-status" id="dsh-rb-status"></div>'
        + '</div>';

      var status = el.querySelector('#dsh-rb-status');
      function renderResult(res) {
        status.textContent = (res && res.ok)
          ? ('安装成功：' + res.packageName + (res.output ? '\n\n' + res.output : ''))
          : ('安装失败：' + (res && res.error ? res.error : '未知错误'));
      }

      el.querySelector('#dsh-rb-npm').addEventListener('click', async function () {
        if (!window.dshDesktop || !window.dshDesktop.installPackage) {
          status.textContent = '错误：未连接到主进程';
          return;
        }
        var spec = el.querySelector('#dsh-rb-pkg').value.trim();
        if (!spec) { status.textContent = '请输入 npm 包名或 git 地址'; return; }
        status.textContent = '正在安装 ' + spec + ' ...';
        try { renderResult(await window.dshDesktop.installPackage(spec)); }
        catch (e) { status.textContent = '安装异常：' + (e && e.message ? e.message : e); }
      });

      el.querySelector('#dsh-rb-pick').addEventListener('click', async function () {
        if (!window.dshDesktop || !window.dshDesktop.pickPluginFile) {
          status.textContent = '错误：未连接到主进程';
          return;
        }
        var file = await window.dshDesktop.pickPluginFile();
        if (!file) { status.textContent = '已取消'; return; }
        status.textContent = '正在安装 ' + file + ' ...';
        try { renderResult(await window.dshDesktop.installPlugin(file)); }
        catch (e) { status.textContent = '安装异常：' + (e && e.message ? e.message : e); }
      });
    }
  });

  // ===== 插件 2：已安装插件 =====
  register({
    id: 'installed-plugins',
    title: '已安装扩展',
    group: 'extensions',
    icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
    render: function (el) {
      el.innerHTML = ''
        + '<div class="dsh-rb-head">已安装扩展</div>'
        + '<div class="dsh-rb-body">'
        + '  <p class="dsh-rb-hint">列出已安装的插件 / 预设 / 技能；带「可交互」的插件可点击弹出面板。</p>'
        + '  <div class="dsh-rb-status" id="dsh-rb-plugins-status">正在加载…</div>'
        + '</div>';

      var status = el.querySelector('#dsh-rb-plugins-status');
      function renderList(list) {
        var installed = (list || []).filter(function (p) { return !p.builtin; });
        var builtin = (list || []).filter(function (p) { return p.builtin; });
        var html = '';
        function row(p) {
          var badges = '';
          var KL = { plugin: '插件', preset: '预设', skill: '技能' };
          if (p.kind && p.kind !== 'plugin') badges += '<span class="dsh-rb-badge">' + (KL[p.kind] || p.kind) + '</span>';
          if (p.hasClient && !p.builtin) badges += '<span class="dsh-rb-badge dsh-rb-badge-interactive">可交互</span>';
          if (p.builtin) badges += '<span class="dsh-rb-badge">内置</span>';
          var desc = p.description ? '<div class="dsh-rb-plugin-desc">' + esc(p.description) + '</div>' : '';
          var cls = (p.hasClient && !p.builtin) ? ' dsh-rb-plugin-clickable' : '';
          return '<div class="dsh-rb-plugin' + cls + '" data-name="' + esc(p.name) + '">'
            + '<div class="dsh-rb-plugin-main">'
            + '<div class="dsh-rb-plugin-name">' + esc(p.name) + (p.version ? ' <span class="dsh-rb-plugin-ver">v' + esc(p.version) + '</span>' : '') + '</div>'
            + '<div class="dsh-rb-plugin-badges">' + badges + '</div>'
            + '</div>'
            + desc
            + '</div>';
        }
        if (installed.length) {
          html += '<div class="dsh-rb-subhead">已安装</div>';
          for (var i = 0; i < installed.length; i++) html += row(installed[i]);
        }
        if (builtin.length) {
          html += '<div class="dsh-rb-subhead">内置</div>';
          for (var j = 0; j < builtin.length; j++) html += row(builtin[j]);
        }
        if (!html) html = '<p class="dsh-rb-hint">没有检测到插件。</p>';
        status.innerHTML = html;

        var all = (list || []);
        var clickables = el.querySelectorAll('.dsh-rb-plugin-clickable');
        for (var k = 0; k < clickables.length; k++) {
          clickables[k].addEventListener('click', function () {
            var name = this.getAttribute('data-name');
            var plugin = null;
            for (var n = 0; n < all.length; n++) { if (all[n].name === name) { plugin = all[n]; break; } }
            setActive(null);
            if (plugin) { openPluginPopup(plugin); }
            else { openSettingsPlugins(); }
          });
        }

        // 右键菜单：删除（内置项不可删）
        var rows = el.querySelectorAll('.dsh-rb-plugin');
        for (var r = 0; r < rows.length; r++) {
          rows[r].addEventListener('contextmenu', function (e) {
            e.preventDefault();
            var name = this.getAttribute('data-name');
            var plugin = null;
            for (var n2 = 0; n2 < all.length; n2++) { if (all[n2].name === name) { plugin = all[n2]; break; } }
            if (!plugin || plugin.builtin) return;
            showContextMenu(e.clientX, e.clientY, [
              { label: '删除', onClick: function () { confirmUninstall(plugin); } }
            ]);
          });
        }
      }
      function load() {
        if (window.dshDesktop && window.dshDesktop.listPlugins) {
          window.dshDesktop.listPlugins().then(renderList).catch(function (e) {
            status.textContent = '加载失败：' + (e && e.message ? e.message : e);
          });
        } else {
          status.textContent = '错误：未连接到主进程';
        }
      }
      reloadInstalled = load;
      load();
    }
  });
})();
