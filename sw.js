// 離線快取：複習、測驗、字庫、原圖頁面與朗讀所需的網站檔案。
// 線上時優先抓最新版並更新快取；離線時才用快取。
// 只處理同網站 GET，不攔截辨識（Gemini）與 Spotify 的連線。
const CACHE_NAME = "english-pages-offline-v1";
const APP_SHELL = [
  "./",
  "./index.html",
  "./review.html",
  "./quiz.html",
  "./manifest-v2.json",
  "./icon.svg?v=20261220b",
  "./css/style.css?v=20261220intro2",
  "./css/style.css?v=20261220flip1",
  "./js/storage.js?v=20261222localsplit1",
  "./js/storage.js?v=20261222starmerge1",
  "./js/storage.js?v=20261220flip1",
  "./js/spotify.js?v=20261222spotifyunfast1",
  "./js/spotify.js?v=20261222spotifyunfast1",
  "./js/ceec-levels.js?v=20261220e",
  "./js/ceec-levels.js",
  "./js/app.js?v=20261222spotifyrevert1",
  "./js/review.js?v=20261222spotifyrevert1",
  "./js/quiz.js?v=20261222spotifyrevert1",
  "./js/theme.js?v=20261220dark",
  "./js/pull-refresh.js?v=20261222pullarrow1",
  "./js/offline.js?v=20261222offline1"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(APP_SHELL.map(async (path) => {
      const response = await fetch(path, { cache: "reload" });
      if (response.ok) await cache.put(path, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith("english-pages-offline-") && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

function cacheKeyFor(request) {
  const url = new URL(request.url);
  if (request.mode === "navigate") {
    url.search = "";
    return url.toString();
  }
  return request;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/spotify-callback.html")) return;

  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(cacheKeyFor(request), response.clone());
      }
      return response;
    } catch (error) {
      const cached = await caches.match(cacheKeyFor(request), { ignoreSearch: request.mode === "navigate" })
        || await caches.match(request, { ignoreSearch: true });
      if (cached) return cached;
      if (request.mode === "navigate") {
        const home = await caches.match("./index.html");
        if (home) return home;
      }
      throw error;
    }
  })());
});
