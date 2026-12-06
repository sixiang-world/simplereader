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

import { paintSearchHit } from "./search-hit.js";
import { beginReadingJump } from "./reading-jumps.js";
import * as CONFIG from "../../config/index.js";
import { cbReg } from "../../../../shared/core/callback/callback-registry.js";
import { setHistory } from "../../utils/helpers/reader.js";
import { pageForLine } from "../../../../shared/core/text/page-navigation.js";

/** @type {HTMLElement|null} The search dialog element */
let searchDlg = null;

/** @type {number} Line number where next search should start */
let searchStartLine = -1;

// The worker has already computed all offsets for this one matching passage.
let lastMatch = null;
let clearPaint = null;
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

function focusReadingSurface() {
    const content = CONFIG.DOM_ELEMENT.CONTENT_CONTAINER;
    (content.querySelector("iframe[data-epub-primary]") || content).focus({ preventScroll: true });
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
        const source = from || document.activeElement;
        returnFocus = source && source !== document.body ? source : null;

        searchDlg = document.createElement("section");
        searchDlg.id = "searchDlg";
        searchDlg.setAttribute("role", "search");
        searchDlg.setAttribute("aria-labelledby", "reader-search-title");
        searchDlg.innerHTML = `
            <div class="search-header">
                <span id="reader-search-title" data-search-label="title"></span>
                <div class="search-header-actions">
                    <button class="search-to-text" type="button" data-search-label="text"></button>
                    <button class="close-btn" type="button" data-search-name="close">✕</button>
                </div>
            </div>
            <div class="search-body">
                <input type="text" class="search-txt" data-search-name="input" />
                <button class="search-btn search-up" type="button" data-search-name="up">▲</button>
                <button class="search-btn search-down" type="button" data-search-name="down">▼</button>
            </div>
            <label class="search-regex-option"><input class="search-regex" type="checkbox" /><span data-search-label="regex"></span></label>
            <div class="search-status" role="status" data-search-label=""></div>
        `;

        // Reserve a row outside the scrollport so the non-modal tools never
        // obscure the live pagination or take its links out of keyboard order.
        CONFIG.DOM_ELEMENT.CONTENT_CONTAINER.closest(".sidebar-splitview-container").append(searchDlg);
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
        searchDlg.querySelector(".search-to-text").addEventListener("click", focusReadingSurface);
        btnUp.addEventListener("click", () => doSearch(false));
        btnDown.addEventListener("click", () => doSearch(true));
        function changeQuery() {
            const running = Boolean(activeSearch);
            cancelSearch();
            search.clearHighlight();
            searchStartLine = -1;
            lastMatch = null;
            searchQuery = null;
            setSearchStatus(running ? "cancelled" : "");
        }
        input.addEventListener("input", changeQuery);
        searchDlg.querySelector(".search-regex").addEventListener("change", changeQuery);
        input.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && !e.isComposing) {
                e.preventDefault();
                doSearch(!e.shiftKey);
            }
        });

        const closeOnEscape = e => {
            if (e.key !== "Escape" || e.defaultPrevented ||
                e.target?.closest?.("dialog, [aria-modal=true], #reader-bookmarks[open], #goLineDlg")) return;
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
        if (returnFocus?.isConnected && returnFocus.getClientRects().length && !returnFocus.hidden) {
            returnFocus.focus({ preventScroll: true });
        } else if (CONFIG.VARS.IS_BOOK_OPENED) {
            focusReadingSurface();
        }
        returnFocus = null;
        searchStartLine = -1;
        lastMatch = null;
        searchQuery = null;
        searchChunks = null;
    },

    /**
     * Clear the current search highlight
     */
    clearHighlight() {
        clearPaint?.();
        clearPaint = null;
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
    let navigation = epub?.navigationSignal;
    const query = JSON.stringify([pattern, useRegex]);
    if (chunks !== searchChunks || query !== searchQuery) {
        searchStartLine = -1;
        lastMatch = null;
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
    function watchNavigation(next) {
        navigation?.removeEventListener("abort", cancelNavigation);
        navigation = next;
        navigation?.addEventListener("abort", cancelNavigation, { once: true });
    }
    watchNavigation(navigation);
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
        worker ??= new Worker(new URL("./search-worker.js", import.meta.url), { type: "module" });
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

    let matchError;
    async function scan(content, start, stop, visible = false) {
        let lineNumber = start;
        while (lineNumber !== stop && isCurrent()) {
            const lines = [];
            for (let count = 0; count < 128 && lineNumber !== stop; count++, lineNumber += step) {
                const text = project(content[lineNumber], template);
                if (text) lines.push({ lineNumber, text });
            }
            let remaining = lines;
            while (remaining.length && isCurrent()) {
                const answer = await matchBatch(remaining);
                if (answer.error) { matchError = answer.error; return answer; }
                if (!answer.result) break;
                if (!visible) return answer;
                const { lineNumber: match, ranges } = answer.result;
                const visibleRanges = epub.visibleSearchRanges(content[match], ranges);
                if (visibleRanges.length) return { result: { lineNumber: match, ranges: visibleRanges } };
                // This candidate cannot be drawn. Keep searching the remainder
                // of the same batch, then the next batch, at most one pass.
                const found = remaining.findIndex(line => line.lineNumber === match);
                if (found < 0) { matchError = "failed"; return { error: matchError }; }
                remaining = remaining.slice(found + 1);
            }
        }
        return {};
    }

    try {
        if (!chunks.length) { setSearchStatus("empty"); return; }
        const sameLineRanges = lastMatch && epub?.isOriginal ?
            epub.visibleSearchRanges(chunks[searchStartLine], lastMatch.ranges) : lastMatch?.ranges;
        const previous = lastMatch?.ranges[lastMatch.occurrence]?.[0];
        const adjacent = down ? sameLineRanges?.findIndex(([offset]) => offset > previous) :
            sameLineRanges?.findLastIndex(([offset]) => offset < previous);
        const cached = adjacent >= 0;
        if (!cached && useRegex) {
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
        let answer = cached ? { result: { lineNumber: searchStartLine, ranges: sameLineRanges } } :
            await scan(chunks, searchStartLine < 0 ? start : searchStartLine + step, limit, epub?.isOriginal);
        let staged = null;
        let stagedFinish = null;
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
                if (!epub.isOriginal || !answer.result) continue;
                const candidate = answer.result;
                const finish = beginReadingJump();
                navigation.removeEventListener("abort", cancelNavigation);
                const result = await epub.showSearchResult(index, {
                    guard: signal, navigation,
                    findHit: async visible => {
                        // Re-bind once staging has advanced its navigation signal.
                        watchNavigation(epub.navigationSignal);
                        const anchor = source[candidate.lineNumber]?.sourcePosition;
                        const text = project(source[candidate.lineNumber], template);
                        const line = verifyLine(visible, anchor, text, template);
                        if (line >= 0) {
                            const ranges = epub.visibleSearchRanges(visible[line], candidate.ranges);
                            if (ranges.length) return { lineNumber: line, ranges };
                        }
                        const found = await scan(visible, line < 0 ? (down ? 0 : visible.length - 1) : line + step,
                            down ? visible.length : -1, true);
                        return found.result;
                    },
                });
                if (!stillOpen()) return;
                if (!result) { setSearchStatus("cancelled"); return; }
                if (result.skipped) {
                    answer = matchError ? { error: matchError } : {};
                    continue;
                }
                staged = result;
                stagedFinish = finish;
                answer = { result: result.hit };
            }
        }
        if (!answer.result && !answer.error && searchStartLine >= 0 && isCurrent()) {
            index = originChapter;
            source = chunks;
            answer = await scan(chunks, start, searchStartLine + step, epub?.isOriginal);
        }
        if (staged ? !stillOpen() : !isCurrent()) return;
        if (answer.error) { setSearchStatus(answer.error); return; }
        if (!answer.result) { setSearchStatus(partial ? "partial" : "empty"); return; }
        const { lineNumber, ranges } = answer.result;
        const occurrence = cached ? adjacent : down ? 0 : ranges.length - 1;
        const finishJump = stagedFinish || beginReadingJump();
        let matchedLine = lineNumber;
        if (staged) {
            if (epub.index !== index || staged.chunks !== CONFIG.VARS.FILE_CONTENT_CHUNKS) return;
        } else if (epub && index !== originChapter) {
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
        } else if (!epub?.isOriginal) {
            const { reader } = await import("./reader.js");
            if (!isCurrent()) return;
            const page = pageForLine(lineNumber, CONFIG.VARS.PAGE_BREAKS, CONFIG.VARS.TOTAL_PAGES);
            if (page !== CONFIG.VARS.CURRENT_PAGE) reader.gotoPage(page, "top", false);
            if (lineNumber !== searchStartLine) CONFIG.DOM_ELEMENT.GET_LINE(lineNumber)?.scrollIntoView({ behavior: "instant", block: "start" });
        }
        if (!stillOpen()) return;
        clearPaint = epub?.isOriginal ? epub.highlight(matchedLine, ranges[occurrence]) :
            highlightLine(matchedLine, ranges[occurrence], project(CONFIG.VARS.FILE_CONTENT_CHUNKS[matchedLine], template));
        lastMatch = { ranges, occurrence };
        searchStartLine = matchedLine;
        searchChunks = CONFIG.VARS.FILE_CONTENT_CHUNKS;
        if (!clearPaint) { setSearchStatus("failed"); return; }
        finishJump();
        setHistory(CONFIG.VARS.BOOK_ID, matchedLine);
        if (ranges.length > 1) setSearchStatus("passage_hit", ` ${occurrence + 1}/${ranges.length}`);
        else setSearchStatus("");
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

// The legacy worker projection appends image descriptions after all text.
function highlightLine(lineNumber, offsets, projection) {
    const el = CONFIG.DOM_ELEMENT.GET_LINE(lineNumber);
    if (!el) return null;
    const images = alternates(el);
    if ((el.textContent || "") + images.map(img => " " + img.alt).join("") !== projection) return null;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return paintSearchHit(document, nodes.concat(images), offsets, true);
}
