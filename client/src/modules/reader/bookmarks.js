import * as CONFIG from "../../config/index.js";
import { cbReg } from "../../../../shared/core/callback/callback-registry.js";
import { parseSourcePosition, resolveSourcePosition } from "../../../../shared/core/text/source-position.js";
import { parseEpubPosition, resolveEpubPosition } from "../epub/epub-position.js";
import { readBookProgress, writeBookProgress } from "../../core/book-progress.js";
import { setHistory } from "../../utils/helpers/reader.js";

const statusRole = "status";
const bookmarkField = "bookmarks";
let renderer = null;
let active = null;

function parsePosition(value) {
    return parseSourcePosition(value) ?? parseEpubPosition(value);
}

function anchorKey(p) {
    return JSON.stringify(p.kind === "txt"
        ? [p.kind, p.line, p.signature]
        : [p.kind, p.path, p.occurrence, p.block, p.signature, p.fragment ?? null]);
}

function bookmarksFor(bookId) {
    try {
        const records = JSON.parse(readBookProgress(bookId, bookmarkField) || "[]");
        if (!Array.isArray(records)) return [];
        return records.flatMap(item => {
            const position = parsePosition(item?.position);
            return position && typeof item.id === "string" ? [{
                id: item.id, position, title: typeof item.title === "string" ? item.title.slice(0, 80) : "",
            }] : [];
        });
    } catch {
        return [];
    }
}

function supportsBookmarks() {
    return !CONFIG.CONST_CONFIG.ANONYMOUS_MODE && !CONFIG.VARS.INIT && CONFIG.VARS.BOOK_ID &&
        CONFIG.VARS.FILE_CONTENT_CHUNKS.some(chunk => parsePosition(chunk?.sourcePosition));
}

function clearBookmarkControls() {
    active?.stop();
    active = null;
    const details = document.getElementById("reader-bookmarks");
    if (!details) return;
    details.open = false;
    details.hidden = true;
    details.replaceChildren();
    details.ontoggle = details.onkeydown = details.onwheel = null;
}

function visibleAnchor() {
    // The panel is fixed in the viewport, so opening or focusing it doesn't
    // scroll the book away from the passage the reader was on.
    for (const element of CONFIG.DOM_ELEMENT.CONTENT_CONTAINER.children) {
        const line = Number(element.dataset.lineNum);
        if (!Number.isSafeInteger(line)) continue;
        const rect = element.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= window.innerHeight || !rect.height) continue;
        const chunk = CONFIG.VARS.FILE_CONTENT_CHUNKS[line];
        const position = parsePosition(chunk?.sourcePosition);
        if (position) return { chunk, position };
    }
    return null;
}

function passageTitle(chunk) {
    let text = (chunk.dropCap?.content || "") + (chunk.content || "");
    if (chunk.source === "epub" || chunk.type === "title") {
        const template = document.createElement("template");
        template.innerHTML = text;
        text = template.content.textContent || template.content.querySelector("img[alt]")?.alt || "";
    }
    return text.trim().replace(/\s+/g, " ").slice(0, 80);
}

export function refreshBookmarkControls(reader) {
    renderer = reader;
    const details = document.getElementById("reader-bookmarks");
    if (!details || !supportsBookmarks()) { clearBookmarkControls(); return; }
    const bookId = CONFIG.VARS.BOOK_ID;
    const epub = CONFIG.VARS.EPUB_SESSION;
    if (active?.bookId === bookId && active.epub === epub) return;
    clearBookmarkControls();

    const styles = () => getComputedStyle(document.documentElement);
    const label = key => styles().getPropertyValue(`--ui_reader_bookmark_${key}`).trim();
    const summary = document.createElement("summary");
    const add = document.createElement("button");
    add.type = "button";
    const status = document.createElement("p");
    status.setAttribute("role", statusRole);
    const list = document.createElement("ul");
    const empty = document.createElement("p");
    empty.className = "bookmark-empty";
    details.append(summary, add, status, empty, list);
    const links = [];
    let jumpRequest;
    let statusKey = "";
    const observer = new MutationObserver(refreshLabels);
    const panel = {
        bookId, epub,
        stop() { jumpRequest?.abort(); observer.disconnect(); },
    };
    active = panel;
    const isCurrent = () => active === panel && !CONFIG.CONST_CONFIG.ANONYMOUS_MODE &&
        CONFIG.VARS.BOOK_ID === bookId && CONFIG.VARS.EPUB_SESSION === epub;

    function refreshLabels() {
        if (!isCurrent()) return;
        summary.textContent = label("list");
        add.textContent = label("add");
        status.textContent = statusKey ? label(statusKey) : "";
        empty.textContent = label("empty");
        for (const [jump, remove, title, number] of links) {
            jump.textContent = title || `${label("item")} ${number}`;
            remove.textContent = label("remove");
            remove.setAttribute("aria-label", `${label("remove")} ${jump.textContent}`);
        }
    }
    function announce(key) { statusKey = key; refreshLabels(); }
    function save(entries) {
        if (!isCurrent()) return false;
        try {
            const encoded = JSON.stringify(entries);
            // This is the same field budget already enforced by ZIP backup.
            if (encoded.length > 128 * 1024) throw new Error("Bookmark storage is full");
            writeBookProgress(bookId, bookmarkField, encoded);
            return true;
        } catch {
            announce("error");
            return false;
        }
    }

    add.onclick = () => {
        if (!isCurrent()) return;
        const anchor = visibleAnchor();
        if (!anchor) { announce("no_position"); return; }
        const all = bookmarksFor(bookId);
        if (all.some(item => anchorKey(item.position) === anchorKey(anchor.position))) {
            announce("duplicate");
            return;
        }
        if (save([...all, { id: crypto.randomUUID(), position: anchor.position, title: passageTitle(anchor.chunk) }])) {
            renderList();
            announce("added");
        }
    };
    function renderList() {
        if (!isCurrent()) return;
        links.length = 0;
        list.replaceChildren();
        const records = bookmarksFor(bookId);
        empty.hidden = records.length !== 0;
        for (const [index, bookmark] of records.entries()) {
            const entry = document.createElement("li");
            const jump = document.createElement("button");
            const remove = document.createElement("button");
            jump.type = remove.type = "button";
            links.push([jump, remove, bookmark.title, index + 1]);
            jump.onclick = async () => {
                if (!isCurrent()) return;
                jumpRequest?.abort();
                const request = new AbortController();
                jumpRequest = request;
                const { signal } = request;
                const chunks = CONFIG.VARS.FILE_CONTENT_CHUNKS;
                announce("jumping");
                let opened = false;
                try {
                    if (epub && bookmark.position.kind === "epub") {
                        opened = await epub.openPosition(bookmark.position, signal);
                    } else if (!epub) {
                        const target = bookmark.position.kind === "epub"
                            ? resolveEpubPosition(chunks, bookmark.position)
                            : resolveSourcePosition(chunks, bookmark.position)?.index;
                        if (Number.isSafeInteger(target) && await reader.gotoLine(target, false, false) === 0 &&
                            isCurrent() && !signal.aborted && chunks === CONFIG.VARS.FILE_CONTENT_CHUNKS) {
                            setHistory(bookId, target);
                            opened = true;
                        }
                    }
                } catch {
                    opened = false;
                }
                if (jumpRequest !== request || signal.aborted || !isCurrent()) return;
                jumpRequest = null;
                announce(opened ? "" : "unavailable");
                if (opened) {
                    details.open = false;
                    summary.focus({ preventScroll: true });
                }
            };
            remove.onclick = () => {
                if (!isCurrent()) return;
                if (save(bookmarksFor(bookId).filter(item => item.id !== bookmark.id))) {
                    renderList();
                    announce("removed");
                    (links[Math.min(index, links.length - 1)]?.[1] ?? add).focus({ preventScroll: true });
                }
            };
            entry.append(jump, remove);
            list.append(entry);
        }
        refreshLabels();
    }
    details.ontoggle = () => { if (details.open) renderList(); };
    details.onwheel = event => event.stopPropagation();
    details.onkeydown = event => {
        if (event.key !== "Escape" || !details.open) return;
        event.preventDefault();
        event.stopPropagation();
        jumpRequest?.abort();
        jumpRequest = null;
        announce("");
        details.open = false;
        summary.focus({ preventScroll: true });
    };
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-lang"] });
    renderList();
    details.hidden = false;
}

// Settings may disable storage on an already-open book; don't leave its titles
// in a hidden panel or let a pending jump write state under anonymous mode.
cbReg.register("reader:willLoad", clearBookmarkControls);
cbReg.register("closeBook", clearBookmarkControls);
cbReg.register("applyReaderMode", () => { if (renderer) refreshBookmarkControls(renderer); });
