// Deliberate jumps only. The stack belongs to this open book and is never serialized.
import * as CONFIG from "../../config/index.js";

const MAX_ENTRIES = 32;
let renderer, closeSearch, owner, entries = [], generation = 0, restoring = false, labels;
const button = () => document.getElementById("reader-jump-back");
const book = () => CONFIG.VARS.IS_BOOK_OPENED && !CONFIG.VARS.INIT &&
    (CONFIG.VARS.EPUB_SESSION || CONFIG.VARS.FILE_CONTENT_CHUNKS);

function render() {
    const el = button();
    if (!el) return;
    el.hidden = !entries.length;
    if (restoring) el.setAttribute("aria-disabled", "true");
    else el.removeAttribute("aria-disabled");
}

export function resetReadingJumps() {
    ++generation;
    owner = null;
    entries = [];
    restoring = false;
    render();
}

export function refreshReadingJumps(reader, dismissSearch) {
    closeSearch = dismissSearch;
    renderer = reader;
    if (owner !== book()) {
        resetReadingJumps();
        owner = book();
    }
    const el = button();
    if (!el || el.onclick) return;
    el.onclick = () => { void goBack(); };
    const root = document.documentElement;
    const update = () => {
        const name = getComputedStyle(root).getPropertyValue("--ui_reader_jump_back").trim();
        el.setAttribute("aria-label", name);
        el.title = name;
    };
    labels ??= new MutationObserver(update);
    labels.observe(root, { attributes: true, attributeFilter: ["data-lang"] });
    update();
}

// The legacy reader and TXT scroll #content and split a chapter into numbered
// pages. A line-relative offset remains useful if reopening changed pagination.
function capture() {
    if (!book() || owner !== book()) return null;
    const session = CONFIG.VARS.EPUB_SESSION;
    if (session?.isOriginal) return session.captureJumpLocation();
    const content = CONFIG.DOM_ELEMENT.CONTENT_CONTAINER;
    const viewport = content.getBoundingClientRect();
    let line = -1, top = 0;
    for (const el of content.children) {
        if (!el.hasAttribute("data-line-num")) continue;
        const rect = el.getBoundingClientRect();
        if (rect.height && rect.bottom > viewport.top && rect.top < viewport.bottom) {
            line = Number(el.dataset.lineNum);
            top = rect.top - viewport.top;
            break;
        }
    }
    return { index: session?.index ?? -1, page: CONFIG.VARS.CURRENT_PAGE, line, top, x: content.scrollLeft, y: content.scrollTop };
}

const same = (a, b) => a && b && a.index === b.index && a.page === b.page &&
    Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2 && a.zoom === b.zoom;

// Capture immediately before acting; commit only after the jump actually
// succeeded. Stale/failed operations and modal notes never add phantom entries.
export function beginReadingJump() {
    const from = capture();
    if (!from) return () => {};
    // A newer deliberate jump may supersede an asynchronous restore.
    restoring = false;
    render();
    const epoch = ++generation;
    return () => {
        if (epoch !== generation || owner !== book()) return;
        const to = capture();
        if (!to || same(from, to) || same(entries.at(-1), from)) return;
        entries.push(from);
        if (entries.length > MAX_ENTRIES) entries.shift();
        render();
    };
}

async function restoreLegacy(location, current) {
    const session = CONFIG.VARS.EPUB_SESSION;
    if (session && location.index !== session.index && !await session.show(location.index)) return false;
    if (!current()) return false;
    // Always render the original page before measuring its line.
    if (CONFIG.VARS.CURRENT_PAGE !== location.page)
        renderer.gotoPage(location.page, "top", false);
    const content = CONFIG.DOM_ELEMENT.CONTENT_CONTAINER;
    let top = location.y;
    const el = CONFIG.DOM_ELEMENT.GET_LINE(location.line);
    if (el) top = content.scrollTop + el.getBoundingClientRect().top - content.getBoundingClientRect().top - location.top;
    content.scrollTo({ left: location.x, top, behavior: "instant" });
    return true;
}

async function goBack() {
    if (restoring || !entries.length || owner !== book()) return;
    const entry = entries.at(-1);
    const cameFromButton = document.activeElement === button();
    closeSearch?.();
    const epoch = ++generation;
    const stillCurrent = () => generation === epoch && book() === owner;
    restoring = true;
    render();
    try {
        const session = CONFIG.VARS.EPUB_SESSION;
        const ok = session?.isOriginal ? await session.restoreJumpLocation(entry, stillCurrent) :
            await restoreLegacy(entry, stillCurrent);
        if (!stillCurrent() || !ok) return;
        entries.pop();
        if (!entries.length && cameFromButton &&
            [button(), document.body, document.getElementById("reader-search-button")].includes(document.activeElement)) {
            const content = CONFIG.DOM_ELEMENT.CONTENT_CONTAINER;
            (content.querySelector("iframe[data-epub-primary]") || content).focus({ preventScroll: true });
        }
    } finally {
        if (stillCurrent()) { restoring = false; render(); }
    }
}
