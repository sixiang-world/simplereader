// BUILD and REQUIRED are embedded by the static build.
const scope = new URL(self.registration.scope);
const prefix = `simplereader:web:v1:${encodeURIComponent(scope.href)}:`;
const cacheName = prefix + BUILD;
const entry = new URL("index.html", scope);
const resources = new Map(REQUIRED.map(([path, hash]) => [new URL(path, scope).href, hash]));
const owns = name => name.startsWith(prefix) && /^[0-9a-f]{20}$/.test(name.slice(prefix.length));
const hex = buffer => Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("");

function validType(path, response) {
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (path.endsWith(".webmanifest")) return type === "application/manifest+json";
    if (path.endsWith(".js") || path.endsWith(".mjs")) return /^(application|text)\/(x-)?(javascript|ecmascript)$/.test(type ?? "");
    if (path.endsWith(".html")) return type === "text/html";
    if (path.endsWith(".css")) return type === "text/css";
    return type !== "text/html";
}

self.addEventListener("install", event => {
    event.waitUntil((async () => {
        const cache = await caches.open(cacheName);
        try {
            const pending = [...resources];
            // Fetch in bounded groups; all checks settle before a failed
            // candidate cache is deleted. An active build is never mutated.
            while (pending.length) {
                const batch = pending.splice(0, 8);
                const result = await Promise.allSettled(batch.map(async ([url, expected]) => {
                    const response = await fetch(new Request(url, { cache: "no-store", redirect: "error" }));
                    if (!response.ok || !validType(new URL(url).pathname, response)) {
                        throw Error(`Cannot install reader resource ${new URL(url).pathname}`);
                    }
                    const actual = hex(await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer()));
                    if (actual !== expected) throw Error(`Reader build changed at ${new URL(url).pathname}`);
                    await cache.put(url, response);
                }));
                const failure = result.find(value => value.status === "rejected");
                if (failure) throw failure.reason;
            }
        } catch (error) {
            await caches.delete(cacheName);
            throw error;
        }
    })());
    // Deliberately no skipWaiting(): every old client keeps its old build.
});

self.addEventListener("activate", event => {
    event.waitUntil((async () => {
        // Only activation may remove previous builds; a failed install
        // never reaches this handler.
        for (const name of await caches.keys()) {
            if (name !== cacheName && owns(name)) await caches.delete(name);
        }
        await self.clients.claim();
    })());
});

self.addEventListener("message", event => {
    const port = event.ports[0];
    if (event.data?.type !== "reader:offline-status" || !port) return;
    event.waitUntil((async () => {
        let ready = false;
        if (await caches.has(cacheName)) {
            const cache = await caches.open(cacheName);
            const available = new Set((await cache.keys()).map(request => request.url));
            ready = [...resources.keys()].every(url => available.has(url));
        }
        port.postMessage({ type: "reader:offline-status", build: BUILD, scope: scope.href, ready });
    })());
});

self.addEventListener("fetch", event => {
    const { request } = event;
    if (request.method !== "GET") return;
    const url = new URL(request.url);
    if (url.origin !== scope.origin) return;
    const landing = request.mode === "navigate" && (url.pathname === scope.pathname || url.pathname === entry.pathname);
    const key = landing ? entry.href : url.href;
    if (!resources.has(key)) return;
    event.respondWith((async () => {
        const cache = await caches.open(cacheName);
        const copy = await cache.match(key);
        if (copy) return copy;
        // Hashed assets can be fetched by their immutable address. For a
        // missing mutable cached resource, only return bytes from this build.
        try {
            const response = await fetch(new Request(key, { cache: "no-store", redirect: "error" }));
            const expected = resources.get(key);
            if (response.ok && validType(new URL(key).pathname, response) &&
                hex(await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer())) === expected) {
                // Repair only this generation after validating the exact manifest entry.
                // A storage quota failure still allows an online read, but not a ready verdict.
                try { await cache.put(key, response.clone()); } catch { /* online-only */ }
                return response;
            }
        } catch {
            // This version is incomplete; never boot it using another build's files.
        }
        return Response.error();
    })());
});
