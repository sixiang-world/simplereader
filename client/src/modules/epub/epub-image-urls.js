const ownedURLs = new Set();

export function isSupportedEpubImageMime(mime) {
    return /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)$/i.test(mime);
}

export function isEpubImageURL(url) {
    return ownedURLs.has(url);
}

export function createEpubImageSession(signal) {
    const assets = new Map();
    signal.addEventListener("abort", () => {
        for (const entry of assets.values()) {
            entry.ready.then(url => {
                ownedURLs.delete(url);
                URL.revokeObjectURL(url);
            }).catch(() => {});
        }
        assets.clear();
    }, { once: true });
    return (path, file, mime, guard = signal) => {
        signal.throwIfAborted();
        if (!isSupportedEpubImageMime(mime)) return null;
        guard.throwIfAborted();
        const existing = assets.get(path);
        if (existing && (existing.url || !existing.guard.aborted)) return existing.ready;
        const entry = { guard, url: null, ready: null };
        entry.ready = (async () => {
            const bytes = await file.async("bytes", undefined, guard);
            signal.throwIfAborted();
            guard.throwIfAborted();
            entry.url = URL.createObjectURL(new Blob([bytes], { type: mime }));
            ownedURLs.add(entry.url);
            return entry.url;
        })();
        assets.set(path, entry);
        // An aborted/failed read is not a reusable image; a later request may retry.
        entry.ready.catch(() => { if (assets.get(path) === entry) assets.delete(path); });
        return entry.ready;
    };
}
