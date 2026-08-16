(function () {
  'use strict';
  if (window.__dshCloseDialogInjected) return;
  window.__dshCloseDialogInjected = true;

  var overlay = document.createElement('div');
  overlay.className = 'dsh-cd-overlay';
  overlay.innerHTML = ''
    + '<div class="dsh-cd-mask"></div>'
    + '<div class="dsh-cd-box" role="dialog" aria-modal="true">'
    +   '<div class="dsh-cd-title">关闭 DSH Desktop</div>'
    +   '<div class="dsh-cd-sub">关闭窗口时你想要：</div>'
    +   '<div class="dsh-cd-detail">「最小化到托盘」会让 DSH 服务继续在后台运行，可从托盘图标恢复窗口。</div>'
    +   '<label class="dsh-cd-remember"><input type="checkbox" class="dsh-cd-check"> 记住我的选择，下次不再询问</label>'
    +   '<div class="dsh-cd-actions">'
    +     '<button type="button" class="dsh-cd-btn dsh-cd-primary" data-action="tray">最小化到托盘</button>'
    +     '<button type="button" class="dsh-cd-btn dsh-cd-ghost" data-action="quit">直接退出</button>'
    +     '<button type="button" class="dsh-cd-btn dsh-cd-ghost" data-action="cancel">取消</button>'
    +   '</div>'
    + '</div>';
  document.body.appendChild(overlay);

  var check = overlay.querySelector('.dsh-cd-check');

  function close() { overlay.classList.remove('dsh-cd-open'); }
  window.__DSHShowCloseDialog = function () {
    check.checked = false;
    overlay.classList.add('dsh-cd-open');
  };
  window.__DSHHideCloseDialog = close;

  function decide(action) {
    var remember = check.checked;
    close();
    if (window.dshDesktop && window.dshDesktop.closeDecision) {
      window.dshDesktop.closeDecision({ action: action, remember: remember });
    }
  }
  overlay.querySelector('[data-action="tray"]').addEventListener('click', function () { decide('tray'); });
  overlay.querySelector('[data-action="quit"]').addEventListener('click', function () { decide('quit'); });
  overlay.querySelector('[data-action="cancel"]').addEventListener('click', function () { decide('cancel'); });
  overlay.querySelector('.dsh-cd-mask').addEventListener('click', function () { decide('cancel'); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') decide('cancel'); });
})();
