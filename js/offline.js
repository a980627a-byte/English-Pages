// 註冊離線快取；不支援的瀏覽器就照常連網使用。
(function () {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("./sw.js").catch(function () {});
  });
})();
