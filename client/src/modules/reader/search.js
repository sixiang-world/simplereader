/**
 * @fileoverview Full text search module
 *
 * Provides a search dialog for finding text within the loaded document.
 * Supports regex search with forward/backward navigation and match highlighting.
 * Ported from simplereader-enhance's showSearch() and adapted for cnb's
 * ES modules architecture and structured FILE_CONTENT_CHUNKS.
 *
 * @module client/src/modules/features/search
 * @requires client/src/config/index
 * @requires client/src/utils/helpers-reader
 */

import * as CONFIG from "../../config/index.js";
import { cbReg } from "../../../../shared/core/callback/callback-registry.js";
import { setHistory } from "../../utils/helpers/reader.js";
import { pageForLine } from "../../../../shared/core/text/page-navigation.js";

/** @type {HTMLElement|null} The search dialog element */
let searchDlg = null;

/** @type {number} Line number where next search should start */
let searchStartLine = -1;

/** @type {Element|null} Currently highlighted element */
let currentHighlight = null;
let activeSearch = null;
let searchChunks = null;
let searchQuery = null;
let languageObserver = null;
let returnFocus = null;

function refreshLabels() {
    if (!searchDlg) return;
    const styles = getComputedStyle(document.documentElement);
    const label = key => styles.getPropertyValue(`--ui_reader_search_${key}`).trim();
    for (const element of searchDlg.querySelectorAll("[data-search-label]")) {
        element.textContent = label(element.dataset.searchLabel) + (element.dataset.detail || "");
    }
    for (const element of searchDlg.querySelectorAll("[data-search-name]")) {
        const name = label(element.dataset.searchName);
        element.setAttribute("aria-label", name);
        element.title = name;
        if (element.matches("input")) element.placeholder = name;
    }
}

function setSearchStatus(status, detail = "") {
    if (!searchDlg) return;
    const state = searchDlg.querySelector("[role=status]");
    state.dataset.searchLabel = status;
    state.dataset.detail = detail;
    refreshLabels();
}

function cancelSearch() {
    activeSearch?.abort();
    activeSearch = null;
}

/**
 * Search module
 * @namespace
 */
export const search = {
    get isOpen() { return Boolean(searchDlg); },

    /**
     * Show the search dialog
     */
    showDialog(from = null) {
        if (searchDlg) { searchDlg.querySelector(".search-txt").focus(); return; }
        returnFocus = from;

        searchDlg = document.createElement("div");
        searchDlg.id = "searchDlg";
        searchDlg.innerHTML = `
            <div class="search-header">
                <span data-search-label="title"></span>
                <button class="close-btn" type="button" data-search-name="close">✕</button>
            </div>
            <div class="search-body">
                <input type="text" class="search-txt" data-search-name="input" />
                <button class="search-btn search-up" type="button" data-search-name="up">▲</button>
                <button class="search-btn search-down" type="button" data-search-name="down">▼</button>
            </div>
            <label class="search-regex-option"><input class="search-regex" type="checkbox" /><span data-search-label="regex"></span></label>
            <div class="search-status" role="status" data-search-label=""></div>
        `;

        document.body.appendChild(searchDlg);
        refreshLabels();
        languageObserver = new MutationObserver(refreshLabels);
        languageObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-lang"] });

        const input = searchDlg.querySelector(".search-txt");
        const btnClose = searchDlg.querySelector(".close-btn");
        const btnUp = searchDlg.querySelector(".search-up");
        const btnDown = searchDlg.querySelector(".search-down");

        input.focus();

        // Event handlers
        btnClose.addEventListener("click", () => this.close());
        btnUp.addEventListener("click", () => doSearch(false));
        btnDown.addEventListener("click", () => doSearch(true));
        function changeQuery() {
            const running = Boolean(activeSearch);
            cancelSearch();
            search.clearHighlight();
            searchStartLine = -1;
            searchQuery = null;
            setSearchStatus(running ? "cancelled" : "");
        }
        input.addEventListener("input", changeQuery);
        searchDlg.querySelector(".search-regex").addEventListener("change", changeQuery);
        input.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                e.preventDefault();
                doSearch(true);
            }
        });

        const closeOnEscape = e => {
            if (e.key !== "Escape") return;
            // The reader uses Escape to return to the shelf. Give the search
            // overlay priority so Escape only cancels the pending query.
            e.preventDefault();
            e.stopImmediatePropagation();
            this.close();
        };
        document.addEventListener("keydown", closeOnEscape, true);
        searchDlg._closeOnEscape = closeOnEscape;
    },

    /**
     * Close the search dialog and clean up
     */
    close() {
        if (!searchDlg) return;

        cancelSearch();
        this.clearHighlight();

        document.removeEventListener("keydown", searchDlg._closeOnEscape, true);

        searchDlg.remove();
        languageObserver?.disconnect();
        languageObserver = null;
        searchDlg = null;
        if (returnFocus && !returnFocus.hidden) returnFocus.focus({ preventScroll: true });
        returnFocus = null;
        searchStartLine = -1;
        searchQuery = null;
        searchChunks = null;
    },

    /**
     * Clear the current search highlight
     */
    clearHighlight() {
        CONFIG.VARS.EPUB_SESSION?.clearHighlight?.();
        if (currentHighlight) {
            for (const mark of currentHighlight.querySelectorAll("mark[data-search-highlight]")) {
                mark.replaceWith(document.createTextNode(mark.textContent));
            }
            for (const img of currentHighlight.querySelectorAll("img[data-search-highlight-image]")) {
                delete img.dataset.searchHighlightImage;
            }
            currentHighlight.normalize();
            currentHighlight = null;
        }
    },
};

cbReg.register("reader:willLoad", () => search.close());
cbReg.register("closeBook", () => search.close());

function alternates(root) {
    return [...root.querySelectorAll("img[alt]")].filter(img => img.getAttribute("alt"));
}

// Only markup of already-processed lines goes into this inert template.
function project(chunk, template) {
    if (!chunk || chunk.synthetic || chunk.type === "seal") return null;
    if (typeof chunk === "object" && chunk.source !== "epub" && chunk.type !== "title") {
        return (chunk.dropCap?.content || "") + (chunk.content || "");
    }
    template.innerHTML = typeof chunk === "object" ? chunk.content || "" : chunk;
    return (template.content.textContent || "") + alternates(template.content).map(img => " " + img.alt).join("");
}

function verifyLine(chunks, anchor, text, template) {
    if (!anchor) return -1;
    const candidates = [];
    for (let i = 0; i < chunks.length; i++) {
        const p = chunks[i]?.sourcePosition;
        if (p?.path !== anchor.path || p.occurrence !== anchor.occurrence || p.signature !== anchor.signature ||
            project(chunks[i], template) !== text) continue;
        if (p.block === anchor.block) return i;
        candidates.push(i);
    }
    return candidates.length === 1 ? candidates[0] : -1;
}

async function doSearch(down = true) {
    if (!searchDlg) return;
    cancelSearch();
    const pattern = searchDlg.querySelector(".search-txt").value;
    const useRegex = searchDlg.querySelector(".search-regex").checked;
    if (!pattern.trim()) { search.clearHighlight(); setSearchStatus(""); return; }
    const controller = new AbortController();
    const { signal } = controller;
    activeSearch = controller;
    const dialog = searchDlg;
    const chunks = CONFIG.VARS.FILE_CONTENT_CHUNKS;
    const epub = CONFIG.VARS.EPUB_SESSION;
    const originChapter = epub?.index;
    const navigation = epub?.navigationSignal;
    const query = JSON.stringify([pattern, useRegex]);
    if (chunks !== searchChunks || query !== searchQuery) {
        searchStartLine = -1;
        searchChunks = chunks;
        searchQuery = query;
    }
    search.clearHighlight();
    setSearchStatus("running");
    const stillOpen = () => !signal.aborted && activeSearch === controller && dialog === searchDlg && epub === CONFIG.VARS.EPUB_SESSION;
    const isCurrent = () => stillOpen() && chunks === CONFIG.VARS.FILE_CONTENT_CHUNKS;
    const cancelNavigation = () => {
        if (stillOpen()) setSearchStatus("cancelled");
        controller.abort();
    };
    navigation?.addEventListener("abort", cancelNavigation, { once: true });
    epub?.signal.addEventListener("abort", cancelNavigation, { once: true });
    const template = document.createElement("template");
    const step = down ? 1 : -1;
    let worker;
    let finishBatch;
    const abort = () => {
        worker?.terminate();
        finishBatch?.({});
    };
    signal.addEventListener("abort", abort, { once: true });

    async function matchBatch(lines) {
        const answer = await new Promise(resolve => {
            const timer = setTimeout(() => {
                if (isCurrent()) setSearchStatus("timeout");
                controller.abort();
            }, 2000);
            finishBatch = value => { clearTimeout(timer); resolve(value); };
            worker.onmessage = ({ data }) => finishBatch(data);
            worker.onerror = () => finishBatch({ error: "failed" });
            worker.onmessageerror = () => finishBatch({ error: "failed" });
            try { worker.postMessage({ lines, pattern, useRegex }); }
            catch { finishBatch({ error: "failed" }); }
        });
        finishBatch = null;
        return answer;
    }

    async function scan(content, start, stop) {
        let lineNumber = start;
        while (lineNumber !== stop && isCurrent()) {
            const lines = [];
            for (let count = 0; count < 128 && lineNumber !== stop; count++, lineNumber += step) {
                const text = project(content[lineNumber], template);
                if (text) lines.push({ lineNumber, text });
            }
            if (!lines.length) continue;
            const answer = await matchBatch(lines);
            if (answer.error || answer.result) return answer;
        }
        return {};
    }

    try {
        if (!chunks.length) { setSearchStatus("empty"); return; }
        worker = new Worker(new URL("./search-worker.js", import.meta.url), { type: "module" });
        if (useRegex) {
            // Validate once in the Worker, even if no incoming line contains text.
            const checked = await matchBatch([]);
            if (!isCurrent()) return;
            if (checked.error) { setSearchStatus(checked.error); return; }
        }
        const limit = down ? chunks.length : -1;
        const start = down ? 0 : chunks.length - 1;
        let source = chunks;
        let index = originChapter;
        let partial = false;
        let answer = await scan(chunks, searchStartLine < 0 ? start : searchStartLine + step, limit);
        if (epub) {
            for (let offset = 1; offset < epub.chapters.length && !answer.result && !answer.error && isCurrent(); offset++) {
                index = (originChapter + step * offset + epub.chapters.length) % epub.chapters.length;
                setSearchStatus("running", ` ${offset + 1}/${epub.chapters.length}`);
                try {
                    source = await epub.readSearchChapter(index, signal);
                } catch {
                    if (!isCurrent()) return;
                    partial = true;
                    continue;
                }
                answer = await scan(source, down ? 0 : source.length - 1, down ? source.length : -1);
            }
        }
        if (!answer.result && !answer.error && searchStartLine >= 0 && isCurrent()) {
            index = originChapter;
            source = chunks;
            answer = await scan(chunks, start, searchStartLine + step);
        }
        if (!isCurrent()) return;
        if (answer.error) { setSearchStatus(answer.error); return; }
        if (!answer.result) { setSearchStatus(partial ? "partial" : "empty"); return; }
        const { lineNumber, ranges } = answer.result;
        let matchedLine = lineNumber;
        if (epub && index !== originChapter) {
            // Unbind only the pre-search chapter signal before our intentional
            // navigation; the compositor still guards against newer navigation.
            navigation.removeEventListener("abort", cancelNavigation);
            const anchor = source[lineNumber]?.sourcePosition;
            const text = project(source[lineNumber], template);
            const landed = await epub.showSearchResult(index, {
                guard: signal, navigation, findLine: visible => verifyLine(visible, anchor, text, template),
            });
            if (!stillOpen()) return;
            if (!landed || epub.index !== index || landed.chunks !== CONFIG.VARS.FILE_CONTENT_CHUNKS) {
                setSearchStatus("cancelled");
                return;
            }
            matchedLine = landed.line;
        } else if (epub?.isOriginal) {
            epub.seekLine(matchedLine);
        } else {
            const { reader } = await import("./reader.js");
            if (!isCurrent()) return;
            const page = pageForLine(lineNumber, CONFIG.VARS.PAGE_BREAKS, CONFIG.VARS.TOTAL_PAGES);
            if (page !== CONFIG.VARS.CURRENT_PAGE) reader.gotoPage(page, "top", false);
            CONFIG.DOM_ELEMENT.GET_LINE(lineNumber)?.scrollIntoView({ behavior: "instant", block: "start" });
        }
        if (!stillOpen()) return;
        if (epub?.isOriginal) epub.highlight(matchedLine,ranges);
        else highlightLine(matchedLine, ranges, project(CONFIG.VARS.FILE_CONTENT_CHUNKS[matchedLine], template));
        setHistory(CONFIG.VARS.BOOK_ID, matchedLine);
        searchStartLine = matchedLine;
        searchChunks = CONFIG.VARS.FILE_CONTENT_CHUNKS;
        setSearchStatus("");
    } catch {
        if (stillOpen()) setSearchStatus("failed");
    } finally {
        navigation?.removeEventListener("abort", cancelNavigation);
        epub?.signal.removeEventListener("abort", cancelNavigation);
        signal.removeEventListener("abort", abort);
        worker?.terminate();
        if (activeSearch === controller) activeSearch = null;
    }
}

/**
 * Highlight a matched line with <mark> tags
 * @param {number} lineNumber
 * @param {Array<[number, number]>} ranges
 */
function highlightLine(lineNumber, ranges, projection) {
    const el = CONFIG.DOM_ELEMENT.GET_LINE(lineNumber);
    if (!el) return;
    const images = alternates(el);
    const visibleText = (el.textContent || "") + images.map(img => " " + img.alt).join("");
    if (visibleText !== projection) return;
    currentHighlight = el;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let position = 0;
    for (const node of nodes) {
        const text = node.textContent;
        const end = position + text.length;
        const matches = ranges.filter(([start, stop]) => start < end && stop > position);
        if (matches.length) {
            const fragment = document.createDocumentFragment();
            let offset = 0;
            for (const [start, stop] of matches) {
                const from = Math.max(start - position, 0);
                const to = Math.min(stop - position, text.length);
                fragment.append(document.createTextNode(text.slice(offset, from)));
                const mark = document.createElement("mark");
                mark.dataset.searchHighlight = "";
                mark.textContent = text.slice(from, to);
                fragment.append(mark);
                offset = to;
            }
            fragment.append(document.createTextNode(text.slice(offset)));
            node.replaceWith(fragment);
        }
        position = end;
    }
    for (const img of images) {
        const end = position + 1 + img.alt.length;
        if (ranges.some(([start, stop]) => start < end && stop > position + 1)) img.dataset.searchHighlightImage = "";
        position = end;
    }
}
