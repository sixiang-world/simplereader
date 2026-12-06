import { readBookProgress, writeBookProgress } from "../../core/book-progress.js";

export function parseEpubPosition(p) {
    return p?.version === 1 && p.kind === "epub" && typeof p.path === "string" && p.path &&
        Number.isSafeInteger(p.occurrence) && p.occurrence >= 0 && Number.isSafeInteger(p.block) && p.block >= 0 &&
        typeof p.signature === "string" && /^[0-9a-f]{1,8}$/.test(p.signature) &&
        (p.fragment === undefined || typeof p.fragment === "string") ? p : null;
}

export function readEpubPosition(bookId) {
    try { return parseEpubPosition(JSON.parse(readBookProgress(bookId, "position") || "null")); }
    catch { return null; }
}

function sameChapter(p, saved) {
    return p?.kind === "epub" && p.path === saved.path && p.occurrence === saved.occurrence;
}

export function resolveEpubPosition(chunks, saved) {
    if (!saved) return null;
    const match = chunks.findIndex(chunk => {
        const p = chunk?.sourcePosition;
        return sameChapter(p, saved) && (saved.fragment && p.fragment === saved.fragment ||
            p.block === saved.block && p.signature === saved.signature);
    });
    if (match >= 0) return match;
    const signatures = chunks.flatMap((chunk, index) => {
        const p = chunk?.sourcePosition;
        return sameChapter(p, saved) && (p.signature === saved.signature || chunk.legacySignatures?.includes(saved.signature)) ? [index] : [];
    });
    return signatures.length === 1 ? signatures[0] : null;
}

export function firstLineOfEpubChapter(chunks, saved) {
    return saved ? chunks.findIndex(chunk => sameChapter(chunk?.sourcePosition, saved)) : -1;
}

export function findEpubPosition(chunks, saved) {
    // An ordinary reopen may start the saved chapter if its exact paragraph
    // changed. A bookmark explicitly requested by the reader never falls back.
    return resolveEpubPosition(chunks, saved) ?? Math.max(0, firstLineOfEpubChapter(chunks, saved));
}

export function saveEpubPosition(bookId, chunks, index) {
    const position = chunks[index]?.sourcePosition ?? (index === chunks.length - 1
        ? chunks.findLast(chunk => chunk?.sourcePosition)?.sourcePosition
        : chunks.find(chunk => chunk?.sourcePosition)?.sourcePosition);
    if (position?.kind === "epub") writeBookProgress(bookId, "position", JSON.stringify(position));
}
