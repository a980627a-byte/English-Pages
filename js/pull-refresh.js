// 下拉強制更新：頁面最上方往下拉，放開後繞過快取重新載入最新版。
// 只換網址參數，不清 localStorage / IndexedDB，卡片與設定都保留。
(function () {
  var THRESHOLD = 72;
  var startX = 0, startY = 0, pulling = false, ready = false, indicator = null;

  function blocked(target) {
    if (!target || !target.closest) return false;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return true;
    // 彈窗開著時不觸發，避免誤觸
    var open = document.querySelector('.apikey-guide:not(.hidden), .modal:not(.hidden)');
    return !!open;
  }

  function show(dy) {
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.setAttribute('aria-hidden', 'true');
      indicator.style.cssText = 'position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 10px);transform:translate(-50%,-8px);z-index:9999;background:#1e3a5f;color:#fff;font-size:14px;font-weight:700;padding:8px 16px;border-radius:999px;box-shadow:0 4px 16px rgba(0,0,0,.25);opacity:0;transition:opacity .15s,transform .15s;pointer-events:none;white-space:nowrap;';
      document.body.appendChild(indicator);
    }
    indicator.textContent = ready ? '放開更新到最新版' : '下拉更新到最新版';
    indicator.style.opacity = dy > 12 ? '1' : '0';
    indicator.style.transform = 'translate(-50%,' + Math.min(18, dy / 4) + 'px)';
  }

  function hide() {
    if (indicator) { indicator.style.opacity = '0'; }
  }

  document.addEventListener('touchstart', function (e) {
    pulling = false; ready = false;
    if (e.touches.length !== 1) return;
    if ((window.scrollY || document.documentElement.scrollTop || 0) > 0) return;
    if (blocked(e.target)) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    pulling = true;
  }, { passive: true });

  document.addEventListener('touchmove', function (e) {
    if (!pulling || e.touches.length !== 1) return;
    var dx = e.touches[0].clientX - startX;
    var dy = e.touches[0].clientY - startY;
    if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) { ready = false; hide(); return; }
    if ((window.scrollY || document.documentElement.scrollTop || 0) > 0) { pulling = false; hide(); return; }
    // 在最上方往下拉：擋住橡皮筋捲動，改顯示更新提示
    if (e.cancelable) e.preventDefault();
    ready = dy >= THRESHOLD;
    show(dy);
  }, { passive: false });

  function end() {
    if (!pulling) return;
    pulling = false;
    hide();
    if (!ready) return;
    ready = false;
    if (indicator) indicator.textContent = '更新中…';
    if (indicator) indicator.style.opacity = '1';
    var url = new URL(window.location.href);
    url.searchParams.set('v', String(Date.now()));
    window.location.replace(url.toString());
  }

  document.addEventListener('touchend', end, { passive: true });
  document.addEventListener('touchcancel', function () { pulling = false; ready = false; hide(); }, { passive: true });
})();
