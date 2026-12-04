import { readBookProgress, writeBookProgress } from "../../core/book-progress.js";

export function readEpubPosition(bookId) {
    try {
        const p = JSON.parse(readBookProgress(bookId, "position") || "null");
        return p?.version === 1 && p.kind === "epub" && typeof p.path === "string" && p.path &&
            Number.isSafeInteger(p.occurrence) && p.occurrence >= 0 && Number.isSafeInteger(p.block) && p.block >= 0 &&
            typeof p.signature === "string" && /^[0-9a-f]{1,8}$/.test(p.signature) &&
            (p.fragment === undefined || typeof p.fragment === "string") ? p : null;
    } catch {
        return null;
    }
}

export function findEpubPosition(chunks, saved) {
    if (!saved) return 0;
    const sameChapter = ({ sourcePosition: p }) => p?.kind === "epub" && p.path === saved.path && p.occurrence === saved.occurrence;
    const match = chunks.findIndex(chunk => {
        const p = chunk.sourcePosition;
        return sameChapter(chunk) && (saved.fragment && p.fragment === saved.fragment ||
            p.block === saved.block && p.signature === saved.signature);
    });
    if (match >= 0) return match;
    const signatures = chunks.flatMap((chunk, index) =>
        sameChapter(chunk) && chunk.sourcePosition.signature === saved.signature ? [index] : []);
    return signatures.length === 1 ? signatures[0] : Math.max(0, chunks.findIndex(sameChapter));
}

export function saveEpubPosition(bookId, chunks, index) {
    const position = chunks[index]?.sourcePosition ?? (index === chunks.length - 1
        ? chunks.findLast(chunk => chunk?.sourcePosition)?.sourcePosition
        : chunks.find(chunk => chunk?.sourcePosition)?.sourcePosition);
    if (position?.kind === "epub") writeBookProgress(bookId, "position", JSON.stringify(position));
}
