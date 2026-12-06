import * as CONFIG from "../../config/index.js";
import { cbReg } from "../../../../shared/core/callback/callback-registry.js";
import { parseSourcePosition, resolveSourcePosition } from "../../../../shared/core/text/source-position.js";
import { parseEpubPosition, resolveEpubPosition } from "../epub/epub-position.js";
import { readBookProgress, writeBookProgress, getBookProgressSession, isBookProgressSessionCurrent, withBookProgressMutation } from "../../core/book-progress.js";
import { setHistory } from "../../utils/helpers/reader.js";
import { beginReadingJump, resetReadingJumps, refreshReadingJumps } from "./reading-jumps.js";
import { search } from "./search.js";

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

function clearReaderTools() {
    resetReadingJumps();
    clearBookmarkControls();
    const trigger = document.getElementById("reader-search-button");
    if (trigger) trigger.hidden = true;
    document.documentElement.removeAttribute("data-reader-epub-menu");
    CONFIG.DOM_ELEMENT.CONTENT_CONTAINER.removeAttribute("data-epub-chapter");
}

function setToolbarName(button, text, showHint = true) {
    if (!button) return;
    button.setAttribute("aria-label", text);
    // Touch taps should invoke a tool, not leave its hover label over the page.
    if (showHint && window.matchMedia("(hover: hover) and (pointer: fine)").matches) button.dataset.title = text;
    else { button._tippy?.hide(); delete button.dataset.title; }
}

function toolbarIcon(label, paths) {
    const title = document.createElement("span");
    title.className = "reader-sr-label";
    title.textContent = label;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "icon-nofill");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", paths);
    svg.append(path);
    return [svg, title];
}

function chapterEntries(epub) {
    const byPath = new Map();
    for (const item of epub.entries) {
        if (!byPath.has(item.path)) byPath.set(item.path, []);
        byPath.get(item.path).push(item);
    }
    return epub.chapters.flatMap(({ path, occurrence }, index) => {
        // Only the first spine occurrence has authored links. Give repeats their own entry.
        const authored = occurrence > 0 ? undefined : byPath.get(path);
        return authored?.length ? authored.map(item => ({ ...item, index })) : [{ index }];
    });
}
function visibleAnchor() {
    if (CONFIG.VARS.EPUB_SESSION?.isOriginal) return CONFIG.VARS.EPUB_SESSION.visibleAnchor();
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
    const trigger = document.getElementById("reader-search-button");
    const root = document.documentElement;
    const isReady = CONFIG.VARS.IS_BOOK_OPENED && !CONFIG.VARS.INIT;
    if (!details || !isReady) { clearReaderTools(); return; }
    refreshReadingJumps(reader, () => search.close());
    if (trigger) {
        trigger.hidden = false;
        trigger.onclick = () => {
            details.open = false;
            search.showDialog(trigger);
        };
        const name = getComputedStyle(root).getPropertyValue("--ui_reader_search_title").trim();
        setToolbarName(trigger, name);
    }
    const bookId = CONFIG.VARS.BOOK_ID;
    const reading = getBookProgressSession(bookId);
    const epub = CONFIG.VARS.EPUB_SESSION;
    const allowBookmarks = Boolean(supportsBookmarks());
    root.toggleAttribute("data-reader-epub-menu", Boolean(epub));
    if (epub) CONFIG.DOM_ELEMENT.CONTENT_CONTAINER.dataset.epubChapter = epub.index;
    else CONFIG.DOM_ELEMENT.CONTENT_CONTAINER.removeAttribute("data-epub-chapter");
    if (active?.bookId === bookId && active.epub === epub && active.allowBookmarks === allowBookmarks && active.reading === reading) {
        if (details.open) active.refreshContents();
        return;
    }
    clearBookmarkControls();
    if (!allowBookmarks && !epub) return;

    const styles = () => getComputedStyle(root);
    const label = key => styles().getPropertyValue(`--ui_reader_bookmark_${key}`).trim();
    const summary = document.createElement("summary");
    summary.id = "reader-navigation";
    summary.className = "btn-icon reader-toolbar-button hasTitle";
    const [icon, summaryText] = toolbarIcon("", "M5 6h14M5 11h9M5 16h7m3-4h4v7l-2-1.3-2 1.3z");
    summary.append(icon, summaryText);

    const contents = document.createElement("div");
    contents.id = "reader-navigation-panel";
    contents.className = "reader-navigation-panel";
    summary.setAttribute("aria-controls", contents.id);
    const nav = document.createElement("nav");
    nav.className = "epub-chapter-nav";
    const navHeading = document.createElement("h2");
    const chapters = document.createElement("div");
    nav.append(navHeading, chapters);
    if (epub) contents.append(nav);

    const bookmarkSection = document.createElement("section");
    const bookmarkHeading = document.createElement("h2");
    const add = document.createElement("button");
    add.type = "button";
    const status = document.createElement("p");
    status.setAttribute("role", statusRole);
    const list = document.createElement("ul");
    const empty = document.createElement("p");
    empty.className = "bookmark-empty";
    if (allowBookmarks) {
        bookmarkSection.append(bookmarkHeading, add, status, empty, list);
        contents.append(bookmarkSection);
    }
    details.append(summary, contents);
    const links = [];
    let jumpRequest;
    let statusKey = "";
    const lifetime = new AbortController();
    const observer = new MutationObserver(() => {
        refreshLabels();
        if (details.open) renderChapters();
    });
    const panel = {
        bookId, epub, allowBookmarks, reading,
        refreshContents() { renderChapters(); },
        stop() { jumpRequest?.abort(); observer.disconnect(); lifetime.abort(); },
    };
    active = panel;
    const isCurrent = () => active === panel && CONFIG.VARS.BOOK_ID === bookId && CONFIG.VARS.EPUB_SESSION === epub;
    const canSave = () => isCurrent() && allowBookmarks && !CONFIG.CONST_CONFIG.ANONYMOUS_MODE;

    function refreshLabels() {
        if (!isCurrent()) return;
        const english = root.dataset.lang === "en";
        summaryText.textContent = epub ? (english ? "Reading navigation" : "阅读导航") : label("list");
        setToolbarName(summary, summaryText.textContent, !details.open);
        navHeading.textContent = english ? "Contents" : "目录";
        nav.setAttribute("aria-label", navHeading.textContent);
        bookmarkHeading.textContent = label("list");
        const searchName = styles().getPropertyValue("--ui_reader_search_title").trim();
        setToolbarName(trigger, searchName);
        add.textContent = label("add");
        status.textContent = statusKey ? label(statusKey) : "";
        empty.textContent = label("empty");
        for (const [jump, remove, title, number] of links) {
            jump.textContent = title || `${label("item")} ${number}`;
            remove.textContent = label("remove");
            remove.setAttribute("aria-label", `${label("remove")} ${jump.textContent}`);
        }
    }
    function renderChapters() {
        if (!epub || !isCurrent()) return;
        const english = root.dataset.lang === "en";
        const sectionName = index => english ? `Section ${index + 1}` : `第 ${index + 1} 节`;
        let marked = false;
        const entries = chapterEntries(epub).map(entry => {
            const button = document.createElement("button");
            button.type = "button";
            button.dataset.epubChapter = entry.index;
            const text = entry.label?.trim();
            button.textContent = text && !/^[^\s]+\.x?html?$/i.test(text) ? text : sectionName(entry.index);
            button.style.setProperty("--toc-depth", Math.min(4, Math.max(0, entry.level || 0)));
            if (!marked && entry.index === epub.index) {
                button.setAttribute("aria-current", "location");
                marked = true;
            }
            button.onclick = async () => {
                const finish = beginReadingJump();
                if (await epub.show(entry.index, entry.fragment) && isCurrent()) {
                    finish();
                    details.open = false;
                    summary.focus({ preventScroll: true });
                }
            };
            return button;
        });
        const shownLabels = new Set(entries.map(button => button.textContent));
        const localHeadings = CONFIG.VARS.ALL_TITLES.filter(([text, line]) => line > 0 && !shownLabels.has(text));
        if (localHeadings.length) {
            const heading = document.createElement("h3");
            heading.textContent = english ? "In this section" : "本节小标题";
            entries.push(heading, ...localHeadings.map(([text, line]) => {
                const button = document.createElement("button");
                button.type = "button";
                button.textContent = text;
                button.onclick = async () => {
                    const finish = beginReadingJump();
                    await reader.gotoChapterTitleLine(line);
                    if (isCurrent()) { finish(); details.open = false; summary.focus({ preventScroll: true }); }
                };
                return button;
            }));
        }
        chapters.replaceChildren(...entries);
    }

    function announce(key) { statusKey = key; refreshLabels(); }
    // Capture this reader's exact original, not whichever file might be
    // restored into the same row later. Read and update inside one cross-tab lock.
    async function save(change) {
        if (!canSave()) return false;
        try {
            return await withBookProgressMutation(async () => {
                if (!canSave()) return false;
                const { bookshelf } = await import("../bookshelf/bookshelf.js");
                const original = await bookshelf.db.getOriginalBook(bookId);
                if (!canSave()) return false;
                if (!reading || getBookProgressSession(bookId) !== reading || !original ||
                    (original.originalRevision ?? null) !== reading.revision || !isBookProgressSessionCurrent(bookId)) {
                    announce("original_changed");
                    return false;
                }
                const entries = change(bookmarksFor(bookId));
                if (!entries) return false;
                const encoded = JSON.stringify(entries);
                if (encoded.length > 128 * 1024) throw new Error("Bookmark storage is full");
                if (writeBookProgress(bookId, bookmarkField, encoded)) return true;
                announce("original_changed");
                return false;
            });
        } catch {
            announce("error");
            return false;
        }
    }

    add.onclick = async () => {
        if (!canSave()) return;
        const anchor = visibleAnchor();
        if (!anchor) { announce("no_position"); return; }
        if (await save(all => {
            if (all.some(item => anchorKey(item.position) === anchorKey(anchor.position))) {
                announce("duplicate");
                return null;
            }
            return [...all, { id: crypto.randomUUID(), position: anchor.position, title: passageTitle(anchor.chunk) }];
        })) {
            if (!canSave()) return;
            renderList();
            announce("added");
        }
    };
    function renderList() {
        if (!canSave()) return;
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
                if (!canSave()) return;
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
            remove.onclick = async () => {
                if (!canSave()) return;
                if (await save(all => all.filter(item => item.id !== bookmark.id))) {
                    if (!canSave()) return;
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
    details.ontoggle = () => {
        setToolbarName(summary, summaryText.textContent, !details.open);
        if (details.open) {
            renderChapters();
            renderList();
        } else {
            jumpRequest?.abort();
            jumpRequest = null;
            statusKey = "";
            chapters.replaceChildren();
            list.replaceChildren();
            links.length = 0;
        }
    };
    details.onwheel = event => event.stopPropagation();
    document.addEventListener("click", event => {
        if (details.open && !event.composedPath().includes(details)) details.open = false;
    }, { signal: lifetime.signal });
    details.onkeydown = event => {
        if (!details.open) return;
        event.stopPropagation();
        if (event.key !== "Escape") return;
        event.preventDefault();
        jumpRequest?.abort();
        jumpRequest = null;
        announce("");
        details.open = false;
        summary.focus({ preventScroll: true });
    };
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-lang"] });
    refreshLabels();
    details.hidden = false;
}

// Settings may disable storage on an already-open book; don't leave its titles
// in a hidden panel or let a pending jump write state under anonymous mode.
cbReg.register("reader:willLoad", clearReaderTools);
cbReg.register("closeBook", clearReaderTools);
cbReg.register("applyReaderMode", () => { if (renderer) refreshBookmarkControls(renderer); });
