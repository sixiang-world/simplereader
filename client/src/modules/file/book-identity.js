const fileIds = new WeakMap();
const revisions = new WeakMap();
export const processedOriginalRevision = Symbol("processed original revision");

export function setBookRevision(file, revision) { revisions.set(file, revision ?? null); }
export function getBookRevision(file) { return revisions.get(file); }

export function associateBookFile(file, bookId, revision) {
    fileIds.set(file, bookId);
    if (revision !== undefined) setBookRevision(file, revision);
    return bookId;
}

export function getBookId(file) {
    return fileIds.get(file);
}

export function allocateBookId(file) {
    return getBookId(file) ?? associateBookFile(file, "book:" + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join(""));
}
