/* 星穹之树 · PWA 支持
 * 1. 在 HTTPS / localhost 下注册 Service Worker（file:// 直接打开时自动跳过）。
 * 2. 浏览器认为站点可以安装时，显示「安装到主屏」按钮。
 */
(function () {
  'use strict';

  var canRegister = 'serviceWorker' in navigator && (
    window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1'
  );

  if (canRegister) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(function (err) {
        if (window.console && console.warn) console.warn('[星穹之树] Service Worker 注册失败：', err);
      });
    });
  }

  var installBtn = document.getElementById('install-btn');
  var deferredPrompt = null;

  function hideInstallButton() {
    if (!installBtn) return;
    installBtn.classList.remove('is-visible');
    installBtn.hidden = true;
  }

  if (installBtn) {
    window.addEventListener('beforeinstallprompt', function (event) {
      // 阻止浏览器自带的小横幅，改用界面里与整体风格一致的按钮。
      event.preventDefault();
      deferredPrompt = event;
      installBtn.hidden = false;
      window.requestAnimationFrame(function () {
        installBtn.classList.add('is-visible');
      });
    });

    installBtn.addEventListener('click', function () {
      if (!deferredPrompt) {
        hideInstallButton();
        return;
      }
      var promptEvent = deferredPrompt;
      deferredPrompt = null;
      hideInstallButton();
      try {
        promptEvent.prompt();
      } catch (err) {
        return;
      }
      if (promptEvent.userChoice && promptEvent.userChoice.then) {
        promptEvent.userChoice.then(function (choice) {
          if (choice && choice.outcome === 'accepted') hideInstallButton();
        }).catch(function () {});
      }
    });

    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      hideInstallButton();
    });

    var inStandalone = false;
    try {
      inStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
        navigator.standalone === true;
    } catch (err) { /* ignore */ }
    if (inStandalone) hideInstallButton();
  }
})();
