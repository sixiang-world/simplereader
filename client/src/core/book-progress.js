const prefix = "simplereader:book:";
const legacySuffix = { line: "", progress: "_progressText", finished: "_isFinished", opened: "_lastopened" };
const sessions = new Map();
const generationKey = bookId => key(bookId, "generation");

// Storage markers are useful for synchronous scrolling, but may fail at
// quota. Bookmarks and deletion also serialize around the original on disk.
const mutationLock = "simplereader:book-progress-mutation";
const invalidation = typeof window !== "undefined" && typeof BroadcastChannel === "function"
    ? new BroadcastChannel(mutationLock) : null;
invalidation?.unref?.();
invalidation?.addEventListener("message", ({data}) => {
    const session = sessions.get(data?.bookId);
    if (session && session.generation === data.generation) session.deleted = true;
});

export function withBookProgressMutation(run) {
    return globalThis.navigator?.locks?.request ? navigator.locks.request(mutationLock, run) : Promise.resolve().then(run);
}

export function beginBookProgressSession(bookId, revision) {
    if (bookId) sessions.set(bookId, { generation: localStorage.getItem(generationKey(bookId)), revision, deleted: false });
}

export function getBookProgressSession(bookId) {
    return sessions.get(bookId);
}

export function isBookProgressSessionCurrent(bookId) {
    const session = sessions.get(bookId);
    return !session || (!session.deleted && session.generation === localStorage.getItem(generationKey(bookId)));
}

export function markBookProgressDeleted(bookId) {
    if (sessions.has(bookId)) sessions.get(bookId).deleted = true;
    try {
        const previous = localStorage.getItem(generationKey(bookId));
        invalidation?.postMessage({bookId, generation: previous});
        localStorage.setItem(generationKey(bookId), crypto.randomUUID());
        clearBookProgress(bookId);
        return true;
    } catch {
        // IndexedDB has already committed. Make room without touching other
        // books, and reattempt tombstones. A denied retry is reported separately.
        try {
            for (const field of progressFields) localStorage.removeItem(key(bookId, field));
            localStorage.setItem(generationKey(bookId), crypto.randomUUID());
            clearBookProgress(bookId);
            return true;
        } catch { return false; }
    }
}

export const progressFields = ["line", "progress", "finished", "opened", "position", "bookmarks"];

function key(bookId, field) {
    return prefix + encodeURIComponent(bookId) + ":" + field;
}

export function readBookProgress(bookId, field) {
    if (!bookId) return null;
    const value = localStorage.getItem(key(bookId, field));
    if (value !== null) return value;
    // Existing rows retain their legacy storage key. Only recognizable book
    // filenames can fall back to the old unscoped progress; leave old keys intact.
    if (Object.hasOwn(legacySuffix, field) && !bookId.startsWith("book:") && /\.(txt|epub|log)$/i.test(bookId)) {
        return localStorage.getItem(bookId + legacySuffix[field]);
    }
    return null;
}

export function seedRestoredBookProgress(bookId, restoredProgress, { newlyInserted = false } = {}) {
    if (!restoredProgress || !bookId) return;
    if (newlyInserted) {
        try { localStorage.setItem(generationKey(bookId), crypto.randomUUID()); }
        catch { /* The original row still carries recovery progress when storage is available. */ }
    }
    for (const field of progressFields) {
        try {
            if (newlyInserted) {
                // A fresh insertion is a new reading generation. Do not let
                // remnants of any previously deleted row override the archive.
                localStorage.setItem(key(bookId, field), restoredProgress[field] ?? "");
                continue;
            }
            if (!Object.hasOwn(restoredProgress, field)) continue;
            const current = localStorage.getItem(key(bookId, field));
            // Only a committed INSERT can retire a tombstone left by deleting this book.
            // Opening a book already in the shelf must keep intentionally cleared state.
            if (current === null) {
                localStorage.setItem(key(bookId, field), restoredProgress[field]);
            }
        } catch {
            // The original row retains the recovery state for a later retry.
            break;
        }
    }
}

export function writeBookProgress(bookId, field, value) {
    if (!bookId || !isBookProgressSessionCurrent(bookId)) return false;
    const storageKey = key(bookId, field);
    if (localStorage.getItem(storageKey) !== String(value)) localStorage.setItem(storageKey, value);
    return true;
}

export function clearBookProgress(bookId) {
    if (!bookId) return;
    // Tombstones prevent an old unscoped progress value from resurfacing.
    for (const field of progressFields) localStorage.setItem(key(bookId, field), "");
}

export function clearAllBookProgress() {
    for (let i = localStorage.length - 1; i >= 0; i--) {
        const storageKey = localStorage.key(i);
        if (storageKey?.startsWith(prefix) && !storageKey.endsWith(":generation")) localStorage.setItem(storageKey, "");
    }
}
