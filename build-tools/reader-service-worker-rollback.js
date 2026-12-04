// Deploy at the same reader-sw.js URL and scope to retire this application worker.
const prefix = `simplereader:web:v1:${encodeURIComponent(self.registration.scope)}:`;

self.addEventListener("activate", event => {
    event.waitUntil((async () => {
        for (const name of await caches.keys()) {
            if (name.startsWith(prefix) && /^[0-9a-f]{20}$/.test(name.slice(prefix.length))) await caches.delete(name);
        }
        await self.registration.unregister();
    })());
});
// No skipWaiting(), clients.claim(), fetch interception, or data deletion.
