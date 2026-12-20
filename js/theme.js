(function () {
  function label() {
    var dark = document.documentElement.dataset.theme === 'dark';
    document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
      b.textContent = dark ? '☀️ 亮色' : '🌙 深色';
    });
  }
  document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
    b.addEventListener('click', function () {
      var dark = document.documentElement.dataset.theme === 'dark';
      if (dark) { delete document.documentElement.dataset.theme; }
      else { document.documentElement.dataset.theme = 'dark'; }
      try { localStorage.setItem('gsat_theme', dark ? 'light' : 'dark'); } catch (e) {}
      label();
    });
  });
  label();
})();
