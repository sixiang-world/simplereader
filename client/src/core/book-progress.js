const prefix = "simplereader:book:";
const legacySuffix = { line: "", progress: "_progressText", finished: "_isFinished", opened: "_lastopened" };
const sessions = new Map();
const generationKey = bookId => key(bookId, "generation");

export function beginBookProgressSession(bookId) {
    if (bookId) sessions.set(bookId, localStorage.getItem(generationKey(bookId)));
}

export function isBookProgressSessionCurrent(bookId) {
    return !sessions.has(bookId) || sessions.get(bookId) === localStorage.getItem(generationKey(bookId));
}

export function markBookProgressDeleted(bookId) {
    localStorage.setItem(generationKey(bookId), crypto.randomUUID());
    clearBookProgress(bookId);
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
