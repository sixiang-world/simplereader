const ownedURLs = new Set();

export function isEpubImageURL(url) {
    return ownedURLs.has(url);
}

export function createEpubImageSession(signal) {
    const assets = new Map();
    signal.addEventListener("abort", () => {
        for (const pending of assets.values()) {
            pending.then(url => {
                ownedURLs.delete(url);
                URL.revokeObjectURL(url);
            }).catch(() => {});
        }
        assets.clear();
    }, { once: true });
    return (path, file, mime) => {
        signal.throwIfAborted();
        if (!/^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)$/i.test(mime)) return null;
        if (!assets.has(path)) {
            const load = async () => {
                const bytes = await file.async("bytes");
                signal.throwIfAborted();
                const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
                ownedURLs.add(url);
                return url;
            };
            assets.set(path, load());
        }
        return assets.get(path);
    };
}
