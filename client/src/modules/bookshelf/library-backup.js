import { guardedEpubArchive, epubLimits } from "../../../../shared/core/file/epub-budget.js";
import { progressFields, readBookProgress, seedRestoredBookProgress } from "../../core/book-progress.js";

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

function checkManifest(manifest) {
    if (manifest?.format !== FORMAT || ![1, 2].includes(manifest.version) || !Array.isArray(manifest.books)
        || !manifest.books.length || manifest.books.length > MAX_BOOKS) throw new Error("Invalid library backup manifest");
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
    let index = 0;
    while (index < entries.length) {
        signal?.throwIfAborted();
        const zip = new JSZip();
        const books = [];
        let total = 0;
        while (index < entries.length && books.length < MAX_BOOKS) {
            const row = await db.getOriginalBook(entries[index].name);
            signal?.throwIfAborted();
            if (!row) throw new Error(entries[index].displayName + ": book was removed while preparing the backup");
            const source = row.data;
            const size = source.size ?? source.byteLength;
            if (size > MAX_BYTES) throw new Error("An original exceeds the volume limit");
            if (total + size > MAX_BYTES) break;
            const id = crypto.randomUUID().replaceAll("-", "");
            const name = row.displayName ?? source.name ?? row.name;
            const progress = cleanProgress(Object.fromEntries(progressFields.map(field => [
                field, readBookProgress(row.name, field) ?? row.restoredProgress?.[field],
            ])));
            const bytes = source instanceof Blob ? await source.arrayBuffer() : source;
            signal?.throwIfAborted();
            const bookId = stableId(row) ?? await db.ensureBackupId(row.name);
            const book = { id, bookId, name, size, sha256: await digest(bytes), epub: row.is_epub ?? /\.epub$/i.test(name),
                eastern: row.isEastern ?? /[\u3000-\u9fff]/.test(name), progress };
            const manifest = JSON.stringify({ format: FORMAT, version: 2, books: [...books, book] });
            if (new TextEncoder().encode(manifest).byteLength > MAX_MANIFEST_BYTES) break;
            zip.file(`books/${id}`, bytes, { createFolders: false });
            books.push(book);
            total += size;
            index++;
        }
        const manifest = { format: FORMAT, version: 2, books };
        checkManifest(manifest);
        zip.file("manifest.json", JSON.stringify(manifest));
        const blob = await zip.generateAsync({ type: "blob", compression: "STORE" });
        signal?.throwIfAborted();
        yield { blob, hasMore: index < entries.length };
    }
}

export async function restoreLibraryVolume(db, file) {
    if (file.size > ARCHIVE_LIMITS.maxTotalBytes + 1024 * 1024) throw new Error("Library backup is too large");
    const zip = guardedEpubArchive(await JSZip.loadAsync(await file.arrayBuffer()), ARCHIVE_LIMITS);
    const manifestBytes = await zip.file("manifest.json")?.async("bytes", MAX_MANIFEST_BYTES);
    if (!manifestBytes || manifestBytes.byteLength > MAX_MANIFEST_BYTES) throw new Error("Invalid library backup manifest size");
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    checkManifest(manifest);
    const report = { added: 0, skipped: 0, failed: [] };
    // Legacy filename keys remain untouched on disk. Their assigned portable
    // identity points back to the same row when restoring into the source shelf.
    const aliases = new Map((await db.listBackupBooks()).map(row => [stableId(row), row.name]));
    for (const book of manifest.books) {
        try {
            const path = `books/${book.id}`;
            if (zip.files[path]?.unsafeOriginalName !== path) throw new Error("Invalid library backup path");
            const bytes = await zip.file(path).async("bytes", book.size);
            if (bytes.byteLength !== book.size || await digest(bytes) !== book.sha256) throw new Error("Original checksum mismatch");
            const identity = manifest.version === 1 ? book.id : book.bookId;
            const name = aliases.get(identity) ?? `book:${identity}`;
            const existing = await db.getOriginalBook(name);
            if (existing) {
                const original = existing.data instanceof Blob ? await existing.data.arrayBuffer() : existing.data;
                if (await digest(original) !== book.sha256) throw Object.assign(new Error("Library backup identifier already exists with different content"), { code: "conflict" });
                // Restoring is additive: never replace a reader's newer or cleared state.
                report.skipped++;
                continue;
            }
            const restoredProgress = cleanProgress(book.progress);
            const added = await db.restoreOriginalBook({
                name, data: new File([bytes], book.name, { type: book.epub ? "application/epub+zip" : "text/plain" }),
                displayName: book.name, backupDigest: book.sha256,
                restoredProgress, is_epub: book.epub, isEastern: book.eastern, isFromLocal: true, processed: false,
            });
            if (added) {
                seedRestoredBookProgress(name, restoredProgress, { newlyInserted: true });
                report.added++;
            } else {
                report.skipped++;
            }
        } catch (error) {
            report.failed.push({ name: book.name, error });
        }
    }
    return report;
}
