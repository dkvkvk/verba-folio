/* Pages stamps SHELL_REVISION with a digest of the deployed assets. */
const SHELL_REVISION = "web-assets-v502-account-auto-dev";
// The first visit and the offline shell must use the same release behind a CDN.
const shellAsset = href => /^[a-f0-9]{64}$/.test(SHELL_REVISION) && /\.(?:js|css)$/.test(href)
  ? href + "?vf=" + SHELL_REVISION : href;
importScripts(shellAsset("./cache-lru.js"));
const scope = self.registration.scope;
const cachePrefix = "verba-folio-shell:" + scope + ":";
const cacheName = cachePrefix + SHELL_REVISION;
const shellFiles = [
  "home.css", "account.css", "home.js", "installers.js", "folio-fox.png",
  "index.html", "exam-kit.js", "exam-tools.js", "exam-room.js", "styles-tokens.css", "styles-base.css", "styles.css", "styles-responsive.css",
  "app-icon-32.png", "manifest.webmanifest", "app-icon-192.png", "app-icon-512.png",
  "sample-papers.js", "paper.schema.json", "vocab-core.js", "study-tools.js", "paper-builder.js", "vocab-study.js", "dicts-store.js", "dicts-catalog.json",
  "writing.js", "writing-guide.json", "writing-tasks.json", "assets-config.js", "cache-lru.js", "web-content.js", "date-field.js", "listening-manifest.json",
  "verba-cloud.js", "verba-cloud-panel.js",
  "vocab-audio.js", "ambient-audio.js", "experience.js", "focus-timer.js", "palette.js", "listening.js", "assistant.js",
  "video-guides.js", "video-panel.js", "mistake-tags.js", "collocations.js", "sync-envelope.js", "sync-merge.js", "sync-providers.js", "sync.js", "sync-page.js", "state-storage.js",
  "highlights.js", "word-collector.js", "vocab-library.js", "vocab-quick.js", "workbench-reading.js", "workbench-writing.js", "workbench-page.js",
  "vocab-sheets.js", "vocab-books.js", "vocab-typing.js", "vocab-page.js", "guide.js",
  "smart-round.js", "smart-round.css", "ui-select.js", "plugins.js", "plugins-registry.json",
  "app-appearance.js", "app-router.js", "app-review.js", "app-analytics.js", "app-assistant.js", "app.js",
];
const urlFor = (path) => new URL(path, scope).href;
const shellUrls = new Set([...shellFiles, "words.tsv"].map(urlFor));

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shellFiles.map((path) => new Request(shellAsset(urlFor(path)), { cache: "reload" })));
    // Local copies of web/ may omit the starter list shipped by Pages.
    try {
      await cache.add(new Request(urlFor("words.tsv"), { cache: "reload" }));
    } catch { /* The shell also works with an empty vocabulary. */ }
    // A replacement waits for existing tabs. Never interrupt a running paper, draft or timer.
  })());
});

self.addEventListener("message", event => {
  if (event.data !== "activate-when-alone") return;
  event.waitUntil((async () => {
    const pages = (await self.clients.matchAll({ type: "window", includeUncontrolled: true }))
      .filter(page => page.url.startsWith(scope));
    if (pages.length === 1 && pages[0].id === event.source?.id) await self.skipWaiting();
    else event.source?.postMessage("update-other-tabs");
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(cachePrefix) && key !== cacheName)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
    // Explicitly saved audio and downloaded papers survive shell replacement within separate budgets.
    await Promise.allSettled(["listening", "content"].map(async kind =>
      (await self.VerbaCache.open(kind, scope)).prune()));
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("Range") || request.headers.has("Authorization")) return;
  const url = new URL(request.url);
  if (url.pathname.startsWith("/v1/")) return;
  if (url.href === urlFor("exam-freq.json") || url.href === urlFor("collocations.json")) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName).catch(() => null);
      const saved = await cache?.match(request).catch(() => null);
      if (saved) return saved;
      const response = await fetch(request);
      if (response.status === 200) await cache?.put(request, response.clone()).catch(() => {});
      return response;
    })());
    return;
  }
  if (url.href === urlFor("video-guides.json")) {
    // Optional data, requested only by an opened explanation. Never block shell installation.
    event.respondWith((async () => {
      const cache = await caches.open(cacheName).catch(() => null);
      try {
        const response = await fetch(request);
        if (response.ok && response.status === 200) {
          await cache?.put(request, response.clone()).catch(() => {});
          return response;
        }
        return (await cache?.match(request)) || response;
      } catch {
        return (await cache?.match(request)) || Response.error();
      }
    })());
    return;
  }
  const contentRoot = urlFor("content/");
  if (url.href.startsWith(contentRoot) && !url.href.startsWith(urlFor("content/audio/"))) {
    event.respondWith((async () => {
      const cache = await self.VerbaCache.open("content", scope).catch(() => null);
      const cached = await cache?.match(request).catch(() => null);
      if (cached) return cached;
      const response = await fetch(request);
      // JSON papers are validated and stored by the page; handle media and other datasets here.
      if (response.status === 200 && !url.pathname.endsWith(".json")) {
        await cache?.put(request, response.clone()).catch(() => {});
      }
      return response;
    })());
    return;
  }
  url.search = "";
  const navigation = request.mode === "navigate" && (url.href === scope || url.href === urlFor("index.html"));
  if (!navigation && !shellUrls.has(url.href)) return;
  // Serve the current shell while checking for an entire new build in the background.
  if (navigation) event.waitUntil(self.registration.update().catch(() => {}));
  event.respondWith((async () => {
    return (await caches.match(navigation ? urlFor("index.html") : shellAsset(url.href), { cacheName })) || fetch(request);
  })());
});
