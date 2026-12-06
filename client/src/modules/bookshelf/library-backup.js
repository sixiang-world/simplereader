import { guardedEpubArchive, epubLimits } from "../../../../shared/core/file/epub-budget.js";
import { progressFields, readBookProgress, seedRestoredBookProgress, withBookProgressMutation } from "../../core/book-progress.js";

const FORMAT = "simplereader-library";
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_BOOKS = 256;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const ARCHIVE_LIMITS = epubLimits({
    maxEntryBytes: MAX_BYTES,
    maxTotalBytes: MAX_BYTES + MAX_MANIFEST_BYTES,
    maxEntries: MAX_BOOKS + 1,
});

async function digest(bytes) {
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
}

function cleanProgress(value) {
    return Object.fromEntries(progressFields.flatMap(field => {
        const entry = value?.[field];
        const maximum = field === "bookmarks" ? 128 * 1024 : 4096;
        return typeof entry === "string" && entry.length <= maximum ? [[field, entry]] : [];
    }));
}

// Archive paths use random IDs, never user-visible names. Plain text accepted by
// MIME may legitimately have no suffix (README) or an unconventional one.
function safeBookName(value) {
    return typeof value === "string" && value.trim().length > 0 && value.length <= 255 &&
        value !== "." && value !== ".." && !/[\\/\u0000-\u001f]/.test(value);
}

const volumeId = /^[a-f0-9]{32}$/;
const unknownDigest = "0".repeat(64);

function checkManifest(manifest) {
    if (manifest?.format !== FORMAT || ![1, 2].includes(manifest.version) || !Array.isArray(manifest.books)
        || !manifest.books.length || manifest.books.length > MAX_BOOKS) throw new Error("Invalid library backup manifest");
    const volume = manifest.volume;
    if (volume !== undefined && (!volume || typeof volume.setId !== "string" || !volumeId.test(volume.setId) ||
        !Number.isSafeInteger(volume.index) || !Number.isSafeInteger(volume.total) ||
        volume.index < 1 || volume.total < volume.index || volume.total > 100000)) {
        throw new Error("Invalid library backup volume identity");
    }
    const ids = new Set();
    const stableIds = new Set();
    let bytes = 0;
    for (const book of manifest.books) {
        if (typeof book?.id !== "string" || !/^[a-f0-9]{32}$/.test(book.id) || ids.has(book.id)
            || typeof book.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(book.sha256)
            || !safeBookName(book.name) || !Number.isSafeInteger(book.size) || book.size < 0
            || typeof book.epub !== "boolean" || typeof book.eastern !== "boolean") throw new Error("Invalid library backup entry");
        if (manifest.version === 2) {
            if (typeof book.bookId !== "string" || !/^[a-f0-9]{32}$/.test(book.bookId) || stableIds.has(book.bookId))
                throw new Error("Invalid library backup book identity");
            stableIds.add(book.bookId);
        }
        ids.add(book.id);
        bytes += book.size;
        if (bytes > MAX_BYTES) throw new Error("Library backup exceeds the volume limit");
    }
}

function stableId(row) {
    return /^book:[a-f0-9]{32}$/.test(row.name) ? row.name.slice(5) : row.backupId;
}

/** A receipt asserts that every original of that volume remains in the shelf. */
export async function getVolumeReceiptState(db, result, storage = localStorage) {
    const { setId, index, total } = result.volume;
    const prefix = `simplereader:backup-set:${setId}:${total}:`;
    const currentReceipt = !result.cancelled && !result.failed.length && result.receipt.length > 0
        ? JSON.stringify(result.receipt) : null;
    // An exhausted localStorage must not hide what was verified for this import.
    let saved = true;
    if (currentReceipt) {
        try { storage.setItem(prefix + index, currentReceipt); }
        catch { saved = false; }
    }
    const originals = new Map((await db.listBackupBooks()).map(row => [stableId(row), row.originalRevision ?? null]));
    const present = [], missing = [];
    const legacy = [];
    for (let i = 1; i <= total; i++) {
        const entry = i === index && currentReceipt || storage.getItem(prefix + i);
        if (entry === "1") legacy.push(i);
        let verified = false;
        try {
            const books = JSON.parse(entry);
            verified = Array.isArray(books) && books.length > 0 && books.length <= MAX_BOOKS &&
                books.every(record => Array.isArray(record) && record.length === 2 && originals.has(record[0]) &&
                    originals.get(record[0]) === record[1]);
        } catch { /* Missing, old or unreadable receipts do not prove completeness. */ }
        (verified ? present : missing).push(i);
    }
    return { present, missing, legacy, saved };
}

export async function* exportLibraryVolumes(db, signal, excluded = new Set()) {
    const entries = (await db.listBackupBooks()).filter(item => !excluded.has(item.name));
    const invalid = [];
    // Never produce a misleading partial backup: offer named exclusions only on request.
    for (const item of entries) {
        signal?.throwIfAborted();
        const name = item.displayName ?? item.name;
        const reason = !safeBookName(name) ? "invalid display name" :
            !Number.isSafeInteger(item.size) || item.size < 0 || item.size > MAX_BYTES
                ? "original exceeds the 128 MiB volume limit or has unknown size" : null;
        if (reason) invalid.push({ key: item.name, name, reason });
    }
    if (invalid.length) {
        throw Object.assign(new Error(invalid.map(x => x.name + ": " + x.reason).join("; ")),
            { invalid, remaining: entries.length - invalid.length });
    }
    const setId = crypto.randomUUID().replaceAll("-", "");
    const groups = [];
    const reserve = 256;
    let group = [], totalBytes = 0, manifestBytes = reserve;
    const encoder = new TextEncoder();
    for (const item of entries) {
        signal?.throwIfAborted();
        const name = item.displayName ?? item.name;
        const progress = cleanProgress(Object.fromEntries(progressFields.map(field => [
            field, readBookProgress(item.name, field) ?? item.restoredProgress?.[field],
        ])));
        const book = { id: crypto.randomUUID().replaceAll("-", ""), bookId: "0".repeat(32), name, size: item.size,
            sha256: unknownDigest, epub: item.is_epub ?? /\.epub$/i.test(name),
            eastern: item.isEastern ?? /[\u3000-\u9fff]/.test(name), progress };
        const metadataBytes = encoder.encode(JSON.stringify(book)).byteLength + 1;
        if (group.length && (group.length === MAX_BOOKS || totalBytes + item.size > MAX_BYTES ||
            manifestBytes + metadataBytes > MAX_MANIFEST_BYTES)) {
            groups.push(group);
            group = []; totalBytes = 0; manifestBytes = reserve;
        }
        group.push({ item, book });
        totalBytes += item.size;
        manifestBytes += metadataBytes;
    }
    if (group.length) groups.push(group);

    for (let index = 0; index < groups.length; index++) {
        signal?.throwIfAborted();
        const zip = new JSZip();
        const books = [];
        for (const { item, book } of groups[index]) {
            const row = await db.getOriginalBook(item.name);
            signal?.throwIfAborted();
            if (!row?.data) throw new Error(book.name + ": original no longer available; start a new backup");
            const source = row.data;
            const bytes = source instanceof Blob ? await source.arrayBuffer() : source;
            if (bytes.byteLength !== book.size || (row.originalRevision ?? null) !== (item.originalRevision ?? null)) {
                throw new Error(book.name + ": original changed during backup; start a new backup");
            }
            signal?.throwIfAborted();
            const bookId = stableId(row) ?? await db.ensureBackupId(row.name, item.originalRevision ?? null);
            books.push({ ...book, bookId, sha256: await digest(bytes) });
            zip.file(`books/${book.id}`, bytes, { createFolders: false });
        }
        const volume = { setId, index: index + 1, total: groups.length };
        const manifest = { format: FORMAT, version: 2, books, volume };
        checkManifest(manifest);
        zip.file("manifest.json", JSON.stringify(manifest));
        const blob = await zip.generateAsync({ type: "blob", compression: "STORE" });
        signal?.throwIfAborted();
        yield { blob, volume, hasMore: index + 1 < groups.length };
    }
}

export async function restoreLibraryVolume(db, file, signal) {
    const report = { added: 0, skipped: 0, failed: [] };
    try {
        signal?.throwIfAborted();
        if (file.size > ARCHIVE_LIMITS.maxTotalBytes + 1024 * 1024) throw new Error("Library backup is too large");
        const zip = guardedEpubArchive(await JSZip.loadAsync(await file.arrayBuffer()), ARCHIVE_LIMITS);
        signal?.throwIfAborted();
        const manifestBytes = await zip.file("manifest.json")?.async("bytes", MAX_MANIFEST_BYTES);
        if (!manifestBytes || manifestBytes.byteLength > MAX_MANIFEST_BYTES) throw new Error("Invalid library backup manifest size");
        const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
        checkManifest(manifest);
        if (manifest.volume) {
            report.volume = manifest.volume;
            report.receipt = [];
        }
        // Legacy filename keys remain untouched on disk. Their assigned portable
        // identity points back to the same row when restoring into the source shelf.
        const aliases = new Map((await db.listBackupBooks()).map(row => [stableId(row), row.name]));
        for (const book of manifest.books) {
            if (signal?.aborted) return { ...report, cancelled: true };
            try {
                const path = `books/${book.id}`;
                if (zip.files[path]?.unsafeOriginalName !== path) throw new Error("Invalid library backup path");
                const bytes = await zip.file(path).async("bytes", book.size);
                if (bytes.byteLength !== book.size || await digest(bytes) !== book.sha256) throw new Error("Original checksum mismatch");
                const identity = manifest.version === 1 ? book.id : book.bookId;
                const name = aliases.get(identity) ?? `book:${identity}`;
                // Keep post-commit progress seeding in the same cross-tab
                // critical section as deletion and bookmark edits.
                await withBookProgressMutation(async () => {
                    signal?.throwIfAborted();
                    const existing = await db.getOriginalBook(name);
                    if (existing) {
                        const original = existing.data instanceof Blob ? await existing.data.arrayBuffer() : existing.data;
                        if (await digest(original) !== book.sha256) throw Object.assign(new Error("Library backup identifier already exists with different content"), { code: "conflict" });
                        // Restoring is additive: never replace a reader's newer or cleared state.
                        report.receipt?.push([identity, existing.originalRevision ?? null]);
                        report.skipped++;
                        return;
                    }
                    const restoredProgress = cleanProgress(book.progress);
                    signal?.throwIfAborted();
                    const originalRevision = crypto.randomUUID();
                    const added = await db.restoreOriginalBook({
                        name, originalRevision, data: new File([bytes], book.name, { type: book.epub ? "application/epub+zip" : "text/plain" }),
                        displayName: book.name, backupDigest: book.sha256,
                        restoredProgress, is_epub: book.epub, isEastern: book.eastern, isFromLocal: true, processed: false,
                    }, signal);
                    if (added) {
                        seedRestoredBookProgress(name, restoredProgress, { newlyInserted: true });
                        report.receipt?.push([identity, originalRevision]);
                        report.added++;
                    } else {
                        const winner = await db.getOriginalBook(name);
                        if (winner?.backupDigest === book.sha256) report.receipt?.push([identity, winner.originalRevision ?? null]);
                        report.skipped++;
                    }
                });
            } catch (error) {
                if (signal?.aborted) return { ...report, cancelled: true };
                report.failed.push({ name: book.name, error });
            }
        }
        if (report.receipt && report.receipt.length !== manifest.books.length) report.receipt = [];
        return signal?.aborted ? { ...report, cancelled: true } : report;
    } catch (error) {
        if (signal?.aborted) return { ...report, cancelled: true };
        throw error;
    }
}
