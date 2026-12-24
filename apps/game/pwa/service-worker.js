const BUILD_ID = __BUILD_ID_LITERAL__;
const PRECACHE = __PRECACHE_LITERAL__;
const CACHE_PREFIX = "vgdev-town-shell-";
const CACHE_NAME = CACHE_PREFIX + BUILD_ID;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        for (const { file, sha256 } of PRECACHE) {
          const url = new URL(file, self.registration.scope);
          const response = await fetch(url, { cache: "reload" });
          if (!response.ok)
            throw new Error(`Precache failed: ${file} (${response.status})`);
          const type = response.headers.get("content-type") ?? "";
          if (
            (file.endsWith(".wasm") && !type.includes("application/wasm")) ||
            (file.endsWith(".js") && !type.includes("javascript"))
          ) {
            throw new Error(`Invalid content type for ${file}: ${type}`);
          }
          const digest = await crypto.subtle.digest(
            "SHA-256",
            await response.clone().arrayBuffer(),
          );
          const actual = Array.from(new Uint8Array(digest), (byte) =>
            byte.toString(16).padStart(2, "0"),
          ).join("");
          if (actual !== sha256)
            throw new Error(`Invalid content hash for ${file}.`);
          await cache.put(url, response);
        }
      } catch (error) {
        await caches.delete(CACHE_NAME);
        throw error;
      }
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  const port = event.ports[0];
  if (!port || !event.data) return;
  if (event.data.type === "GET_BUILD_ID") {
    port.postMessage({ type: "BUILD_ID", buildId: BUILD_ID });
  } else if (event.data.type === "ACTIVATE") {
    event.waitUntil(
      (async () => {
        const clients = await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true,
        });
        const scoped = clients.filter((client) =>
          client.url.startsWith(self.registration.scope),
        );
        if (
          !event.source ||
          scoped.length !== 1 ||
          scoped[0].id !== event.source.id
        ) {
          port.postMessage({ type: "BLOCKED" });
          return;
        }
        port.postMessage({ type: "ACTIVATING", buildId: BUILD_ID });
        await self.skipWaiting();
      })(),
    );
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  // A streaming audio response would block activation of the next worker.
  if (request.destination === "audio" && navigator.onLine) return;
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    !url.href.startsWith(self.registration.scope)
  )
    return;
  const relativePath = url.pathname.slice(
    new URL(self.registration.scope).pathname.length,
  );
  const staticPath =
    relativePath.startsWith("assets/") ||
    relativePath.startsWith("icons/") ||
    relativePath.startsWith("chunks/") ||
    relativePath === "sw.js" ||
    relativePath === "manifest.webmanifest" ||
    /\.[^/]+$/.test(relativePath);
  if (request.mode === "navigate" && !staticPath) {
    event.respondWith(
      caches
        .open(CACHE_NAME)
        .then((cache) =>
          cache.match(new URL("index.html", self.registration.scope)),
        )
        .then((response) => {
          if (!response)
            throw new Error("Cached application shell is unavailable.");
          return response;
        }),
    );
    return;
  }
  if (
    !url.pathname.startsWith(
      new URL("assets/", self.registration.scope).pathname,
    ) &&
    !PRECACHE.some(
      ({ file }) =>
        new URL(file, self.registration.scope).pathname === url.pathname,
    )
  )
    return;
  event.respondWith(
    (async () => {
      const current = await caches.open(CACHE_NAME);
      const hit = await current.match(request);
      if (hit) return hit;
      if (
        url.pathname.startsWith(
          new URL("assets/", self.registration.scope).pathname,
        )
      ) {
        for (const name of await caches.keys()) {
          if (name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME) {
            const previous = await caches.open(name);
            const old = await previous.match(request);
            if (old) return old;
          }
        }
      }
      return fetch(request);
    })(),
  );
});
