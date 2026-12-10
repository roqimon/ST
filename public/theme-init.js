(function () {
  var THEME_META = {
    'bp-official': '#1a2450',
    'emerald': '#065f46',
    'slate': '#0f172a',
    'indigo': '#312e81',
    'ocean': '#0c4a6e',
    'orange': '#f25c05'
  };
  try {
    var saved = localStorage.getItem('st_theme') || 'bp-official';
    var valid = Object.prototype.hasOwnProperty.call(THEME_META, saved) ? saved : 'bp-official';
    if (valid !== 'bp-official') {
      document.documentElement.setAttribute('data-theme', valid);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME_META[valid]);
  } catch (e) {}

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('link[data-async-font]').forEach(function (el) {
      el.media = 'all';
    });
  });

  if ('serviceWorker' in navigator) {
    var hadController = Boolean(navigator.serviceWorker.controller);
    var refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController || refreshing) return;
      refreshing = true;
      window.location.reload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    });
  }
})();
