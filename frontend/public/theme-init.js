(function () {
  try {
    var raw = window.localStorage && window.localStorage.getItem('admin_theme');
    var theme = raw === 'dark' ? 'dark' : raw === 'sepia' || raw === 'eyecare' ? 'sepia' : 'light';
    var root = document.documentElement;
    root.classList.remove('dark', 'sepia');
    if (theme !== 'light') root.classList.add(theme);
    root.setAttribute('data-theme', theme);
    var colors = { light: '#f9f8fc', dark: '#171923', sepia: '#f4efe6' };
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', colors[theme] || colors.light);
  } catch {
    // 隐私模式或禁用本地存储时静默回退默认浅色主题
  }
})();
