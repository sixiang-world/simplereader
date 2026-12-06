// Host-side reader tools for a scriptless publication document. Keep the book DOM
// inside its own browsing context: no adoption of markup, styles or ids into the app.
import * as CONFIG from "../../config/index.js";
import { beginReadingJump } from "./reading-jumps.js";
import { publicationNoteViewer } from "./publication-note.js";
import {
    openOriginalPublication,
    prepareOriginalChapter,
    getOriginalSearchDocument,
} from "../epub/original-renderer.js";
import { parseEpubPosition, readEpubPosition, resolveEpubPosition } from "../epub/epub-position.js";
import { sourceSignature } from "../../../../shared/core/text/source-position.js";
import { writeBookProgress } from "../../core/book-progress.js";
import { refreshBookmarkControls } from "./bookmarks.js";
import { reader } from "./reader.js";
import { search } from "./search.js";
import { isSearchHitVisible, paintSearchHit } from "./search-hit.js";

const blockSelector =
    "p,li,h1,h2,h3,h4,h5,h6,td,th,figcaption,pre,dt,dd,blockquote,div,section,article,figure,body,svg";
const blocksIgnored = "style,script,title,desc,rt,template,[hidden],[aria-hidden=true]";

// Each contiguous run belongs to its nearest block, rather than copying textContent
// from every ancestor (which duplicates nested headings, lists and whole chapters).
const passageIndices = new WeakMap();
function passages(doc, chapter) {
    const body = doc.body ?? doc.documentElement;
    const groups = [];
    const nodes = doc.createTreeWalker(body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let node;
    while ((node = nodes.nextNode())) {
        const textNode = node.nodeType === Node.TEXT_NODE;
        if (!textNode && node.localName !== "img" && node.localName !== "image") continue;
        const parent = textNode ? node.parentElement : node;
        if (!parent || parent.closest(blocksIgnored)) continue;
        const element = parent.closest(blockSelector) || parent;
        const value = textNode ? node.data : node.getAttribute("alt") || "";
        const last = groups.at(-1);
        if (!value.trim() && textNode && (!last || last.element !== element)) continue;
        const group = last?.element === element ? last : { element, parts: [], nodes: [] };
        if (group !== last) groups.push(group);
        group.parts.push(value);
        group.nodes.push(node);
    }
    if (!groups.length) groups.push({ element: body, parts: [""], nodes: [] });
    const byElement = new WeakMap();
    passageIndices.set(doc, byElement);
    return groups.map(({ element, nodes, parts }, block) => {
        if (!byElement.has(element)) byElement.set(element, block);
        for (const node of nodes)
            if (node.nodeType === Node.ELEMENT_NODE) byElement.set(node, block);
        const content = parts.join("");
        const fragment = element.id || undefined;
        return {
            element,
            nodes,
            content,
            sourcePosition: {
                version: 1,
                kind: "epub",
                path: chapter.path,
                occurrence: chapter.occurrence ?? 0,
                block,
                signature: sourceSignature(content),
                ...(fragment ? { fragment } : {}),
            },
        };
    });
}

function firstVisible(stage, chunks) {
    const doc = stage.document,
        win = doc?.defaultView;
    if (!win) return 0;
    const vertical = win.getComputedStyle(doc.documentElement).writingMode.startsWith("vertical");
    // DOM geometry is relative to the frame's own viewport, even when fixed-layout
    // pages are scaled by their outer frame.
    const w = win.innerWidth,
        h = win.innerHeight;
    const pts = vertical
        ? [
              [w - 12, 12],
              [w / 2, 12],
              [w / 2, h / 2],
          ]
        : [
              [12, 12],
              [w / 2, 12],
              [w / 2, h / 4],
              [w / 2, h / 2],
          ];
    for (const [x, y] of pts) {
        const hit = doc.elementFromPoint(x, y);
        if (!hit || hit === doc.body || hit === doc.documentElement) continue;
        const indices = passageIndices.get(doc);
        for (let el = hit; el && el !== doc.documentElement; el = el.parentElement) {
            const index = indices?.get(el);
            if (index !== undefined) return index;
        }
    }
    for (const [i, chunk] of chunks.entries()) {
        const r = chunk.element.getBoundingClientRect();
        if (r.bottom > 0 && r.right > 0 && r.left < w && r.top < h && r.height > 0) return i;
    }
    return 0;
}

export async function openPublicationSession(
    pkg,
    { signal, getBookId, activate, onChapter, onError },
) {
    const publication = await openOriginalPublication(pkg, { signal });
    const chapters = publication.spine;
    if (!chapters.length) throw new Error("EPUB has no readable spine");
    const content = CONFIG.DOM_ELEMENT.CONTENT_CONTAINER;
    let current,
        pending,
        index = -1,
        disposed = false,
        mounted = false;
    let navigation = new AbortController();
    const notes = publicationNoteViewer(
        pkg,
        signal,
        (link) => {
            if (!chapters.some((ch) => ch.path === link.path)) return false;
            void session.openLink(link);
            return true;
        },
        onError,
    );
    const entries = publication.toc || [];
    const live = () => !disposed && !signal.aborted;
    const eligible = () =>
        live() &&
        CONFIG.VARS.EPUB_SESSION === session &&
        !CONFIG.CONST_CONFIG.ANONYMOUS_MODE &&
        CONFIG.VARS.BOOK_ID;
    function neighbor(delta) {
        let next = current?.stage.nextIndex ? current.stage.nextIndex(delta) : index + delta;
        while (chapters[next]?.linear === false) next += delta;
        return chapters[next] ? next : -1;
    }
    function explicitLine(locator) {
        if (!current) return -1;
        const { stage, chunks, pin } = current;
        if (locator.fragment) {
            const target = stage.document.getElementById(locator.fragment);
            const i =
                target &&
                chunks.findIndex(
                    (c) =>
                        c.element === target ||
                        c.element.contains(target) ||
                        target.contains(c.element),
                );
            if (Number.isSafeInteger(i) && i >= 0) return i;
        }
        return pin && Math.abs(pin.progress - locator.progression) < 0.0001 ? pin.line : -1;
    }
    function offsetIn(chunk) {
        const win = chunk.element.ownerDocument.defaultView;
        const rect = chunk.element.getBoundingClientRect();
        const writing = win.getComputedStyle(chunk.element).writingMode;
        const horizontal = /vertical|sideways/.test(writing);
        const distance = horizontal
            ? writing.endsWith("-rl")
                ? rect.right - win.innerWidth
                : -rect.left
            : -rect.top;
        return Math.max(
            0,
            Math.min(1, distance / Math.max(1, horizontal ? rect.width : rect.height)),
        );
    }
    function bookProgress(locator, save = false) {
        if (!current || CONFIG.VARS.EPUB_SESSION !== session) return;
        const { stage, chunks } = current;
        const part = Number.isFinite(locator?.progression)
            ? Math.max(0, Math.min(1, locator.progression))
            : 0;
        const progress = (100 * (index + part)) / chapters.length;
        const formatted = Number(progress.toFixed(1)) + "%";
        CONFIG.DOM_ELEMENT.PROGRESS_TITLE.textContent = CONFIG.VARS.BOOK_AND_AUTHOR.bookName;
        CONFIG.DOM_ELEMENT.PROGRESS_CONTENT.textContent = formatted;
        if (CONFIG.DOM_ELEMENT.PROGRESS_BAR) {
            CONFIG.DOM_ELEMENT.PROGRESS_BAR.value = String(progress);
            CONFIG.DOM_ELEMENT.PROGRESS_BAR.setAttribute("aria-valuetext", formatted);
        }
        const id = eligible();
        if (save && id) {
            const exact = explicitLine(locator);
            const chunk = chunks[exact >= 0 ? exact : firstVisible(stage, chunks)];
            const position = chunk.sourcePosition;
            writeBookProgress(
                id,
                "position",
                JSON.stringify({
                    ...position,
                    ...(locator.fragment ? { fragment: locator.fragment } : {}),
                    originalProgression: part,
                    originalOffset: exact >= 0 ? (current.pin?.line === exact ? current.pin.offset || 0 : 0) : offsetIn(chunk),
                }),
            );
            writeBookProgress(id, "progress", formatted);
            writeBookProgress(
                id,
                "finished",
                String(
                    index === chapters.length - 1 && (part >= 0.999 || stage.layout === "fixed"),
                ),
            );
        }
    }
    function destroyCurrent(c) {
        if (!c) return;
        c.stage.dispose();
        c.host.remove();
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        notes.close();
        pending?.abort();
        navigation.abort();
        signal.removeEventListener("abort", dispose);
        window.removeEventListener("pagehide", flush);
        if (CONFIG.VARS.EPUB_SESSION === session) content.removeAttribute("data-epub-layout");
        destroyCurrent(current);
        current = null;
        publication.close?.();
    }
    function flush() {
        if (current) bookProgress(current.stage.getPosition(), true);
    }
    function seek(chunk, offset = 0) {
        if (!chunk || !current) return false;
        if (chunk.sourcePosition.fragment && !offset)
            current.stage.goTo({ fragment: chunk.sourcePosition.fragment });
        else {
            current.stage.goTo({ progression: current.stage.getPosition().progression }); // clear prior explicit fragment
            chunk.element.scrollIntoView({
                block: "start",
                inline: "nearest",
                behavior: "instant",
            });
            if (offset > 0 && offset <= 1) {
                const win = chunk.element.ownerDocument.defaultView;
                const writing = win.getComputedStyle(chunk.element).writingMode;
                const rect = chunk.element.getBoundingClientRect();
                if (/vertical|sideways/.test(writing))
                    win.scrollBy({
                        left: rect.width * offset * (writing.endsWith("-rl") ? -1 : 1),
                        behavior: "instant",
                    });
                else win.scrollBy({ top: rect.height * offset, behavior: "instant" });
            }
        }
        current.pin = {
            line: chunk.sourcePosition.block,
            progress: current.stage.getPosition().progression,
        };
        bookProgress(current.stage.getPosition(), true);
        return true;
    }
    function frameKeys(e) {
        if (
            e.defaultPrevented ||
            e.isComposing ||
            e.altKey ||
            e.metaKey ||
            e.ctrlKey ||
            e.shiftKey ||
            !live() ||
            e.target.closest?.("input,textarea,select,button,[contenteditable=true]")
        )
            return;
        // Frame events do not bubble into the host, so give its search dialog the
        // same priority as its document-level Escape capture handler.
        if (search.isOpen && e.key === "Escape") {
            e.preventDefault();
            search.close();
            return;
        }
        if (["ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Escape", "f", "g"].includes(e.key))
            document.onkeydown?.(e);
    }
    async function show(next, target, bottom = false, request = null) {
        if (
            !live() ||
            !chapters[next] ||
            (request && (request.guard.aborted || request.navigation !== navigation.signal))
        )
            return false;
        notes.close();
        pending?.abort();
        const operation = new AbortController();
        pending = operation;
        navigation.abort();
        navigation = new AbortController();
        // An outstanding search owns preparation, not the lifetime of a successfully
        // displayed chapter; closing the search afterwards must not remove its iframe.
        const forwardCancel = () => operation.abort();
        request?.guard.addEventListener("abort", forwardCancel, { once: true });
        const guard = AbortSignal.any([operation.signal, signal]);
        let stage, host;
        try {
            stage = await prepareOriginalChapter(pkg, next, { signal: guard });
            guard.throwIfAborted();
            host = document.createElement("div");
            host.className = "epub-publication-stage";
            host.dataset.staging = "";
            // A hidden candidate still needs the active reading column's media
            // query viewport (the default staging host covers the whole window).
            if (request?.findHit && current) {
                const { width, height } = current.host.getBoundingClientRect();
                host.style.width = `${width}px`;
                host.style.height = `${height}px`;
            }
            host.inert = true;
            content.append(host);
            const prepared = stage;
            await stage.mount(host, {
                onKeyDown: frameKeys,
                onSpreadChange: () => {
                    if (current?.stage === prepared) reader.generatePagination();
                },
                onBeforeLocalJump: () => current?.stage === prepared ? beginReadingJump() : null,
                onNavigate: (link) => {
                    if (current?.stage === prepared) void session.openLink(link);
                },
                onLocation: (locator) => {
                    if (current?.stage === prepared) bookProgress(locator, true);
                },
            });
            guard.throwIfAborted();
            const chunks = passages(stage.document, chapters[next]);
            const hit = request?.findHit ? await request.findHit(chunks) : null;
            guard.throwIfAborted();
            if (request?.findHit && !hit) return { skipped: true };
            const match = hit?.lineNumber ?? request?.findLine?.(chunks);
            if (request && (!Number.isSafeInteger(match) || match < 0)) return false;
            if (!mounted) {
                await activate(host, session);
                guard.throwIfAborted();
                mounted = true;
            }
            const previous = current;
            current = { host, stage, chunks };
            index = next;
            delete host.dataset.staging;
            if (request?.findHit) {
                host.style.removeProperty("width");
                host.style.removeProperty("height");
            }
            host.inert = false;
            content.dataset.epubLayout = "original";
            CONFIG.VARS.FILE_CONTENT_CHUNKS = chunks;
            CONFIG.VARS.CURRENT_PAGE = index + 1;
            CONFIG.VARS.TOTAL_PAGES = chapters.length;
            destroyCurrent(previous);
            if (request && !hit) seek(chunks[match]);
            else if (typeof target === "string" && target) stage.goTo({ fragment: target });
            else if (target && parseEpubPosition(target)) {
                const line = resolveEpubPosition(chunks, target);
                if (
                    target.fragment &&
                    !target.originalOffset &&
                    stage.document.getElementById(target.fragment)
                )
                    stage.goTo({ fragment: target.fragment });
                else if (line !== null) seek(chunks[line], target.originalOffset);
                else if (Number.isFinite(target.originalProgression))
                    stage.goTo({ progression: target.originalProgression });
            } else if (bottom || Number.isFinite(target?.progression))
                stage.goTo({ progression: bottom ? 1 : target.progression });
            reader.generatePagination();
            refreshBookmarkControls(reader);
            onChapter?.();
            bookProgress(stage.getPosition(), Boolean(previous));
            return request ? { chunks, line: match, hit } : true;
        } catch (e) {
            if (guard.aborted || !live()) return false;
            if (!mounted) throw e;
            onError(e);
            return false;
        } finally {
            request?.guard.removeEventListener("abort", forwardCancel);
            if (pending === operation) pending = null;
            if (stage && current?.stage !== stage) {
                stage.dispose();
                host?.remove();
            }
        }
    }
    const session = {
        isOriginal: true,
        rtl: publication.pageProgression === "rtl",
        chapters,
        entries,
        signal,
        dispose,
        show,
        get index() {
            return index;
        },
        get navigationSignal() {
            return navigation.signal;
        },
        move(delta) {
            const at = neighbor(delta);
            if (at < 0) return false;
            void show(at);
            return true;
        },
        turnScreen(delta) {
            if (!current || pending) return false;
            if (current.stage.scrollScreen(delta)) return true;
            const at = neighbor(delta);
            // Returning across a boundary lands on the last screen, not the start
            // of the previous chapter. Fixed spreads use the same spine order as arrows.
            return at >= 0 && show(at, undefined, delta < 0);
        },
        canMove(delta) {
            return neighbor(delta) >= 0;
        },
        showProgress(value) {
            const unit = Math.max(0, Math.min(1, value / 100)) * chapters.length;
            const next = Math.min(chapters.length - 1, Math.floor(unit));
            if (next === index) current.stage.goTo({ progression: unit - next });
            else void show(next, { progression: unit - next });
        },
        async openLink({ path, fragment }) {
            const next =
                chapters[index]?.path === path
                    ? index
                    : chapters.findIndex((ch) => ch.path === path);
            if (next < 0) return notes.open({ path, fragment });
            const finish = beginReadingJump();
            if (next === index) {
                const ok = current.stage.goTo({ fragment, progression: 0 });
                if (ok) { bookProgress(current.stage.getPosition(), true); finish(); }
                return ok;
            }
            const opened = await show(next, fragment);
            if (opened) finish();
            return opened;
        },
        async readSearchChapter(next, guard) {
            const doc = await getOriginalSearchDocument(pkg, next, {
                signal: AbortSignal.any([guard, signal]),
            });
            return passages(doc, chapters[next]).map(({ content, sourcePosition }) => ({
                content,
                sourcePosition,
            }));
        },
        showSearchResult(next, request) {
            return show(next, undefined, false, request);
        },
        async openPosition(target, guard = signal) {
            const p = parseEpubPosition(target);
            if (!p || guard.aborted || !live()) return false;
            const next = chapters.findIndex(
                (ch) => ch.path === p.path && (ch.occurrence ?? 0) === p.occurrence,
            );
            if (next < 0) return false;
            if (next === index) {
                const hit = resolveEpubPosition(current.chunks, p);
                return hit !== null && seek(current.chunks[hit]);
            }
            return Boolean(
                await show(next, undefined, false, {
                    guard,
                    navigation: navigation.signal,
                    findLine: (chunks) => resolveEpubPosition(chunks, p),
                }),
            );
        },
        captureJumpLocation() {
            if (!current) return null;
            const { stage, chunks } = current;
            const block = firstVisible(stage, chunks);
            return { index, ...stage.jumpViewport(), block, offset: offsetIn(chunks[block]),
                progression: stage.getPosition().progression };
        },
        async restoreJumpLocation(snapshot, stillCurrent) {
            if (snapshot.index !== index && !await show(snapshot.index)) return false;
            if (!stillCurrent() || !current || index !== snapshot.index) return false;
            const { stage, chunks } = current;
            if (stage.layout === "fixed") stage.setZoom(snapshot.zoom);
            const viewport = stage.jumpViewport();
            if (stage.layout === "fixed" || (viewport.width === snapshot.width && viewport.height === snapshot.height &&
                viewport.viewportW === snapshot.viewportW && viewport.viewportH === snapshot.viewportH))
                stage.restoreViewport(snapshot);
            else if (chunks[snapshot.block]) seek(chunks[snapshot.block], snapshot.offset);
            else stage.goTo({ progression: snapshot.progression });
            current.pin = null;
            bookProgress(stage.getPosition(), true);
            return true;
        },
        visibleAnchor() {
            if (!current) return null;
            const locator = current.stage.getPosition(),
                exact = explicitLine(locator);
            const chunk =
                current.chunks[exact >= 0 ? exact : firstVisible(current.stage, current.chunks)];
            return { chunk, position: chunk.sourcePosition };
        },
        seekLine(line) {
            return seek(current?.chunks[line]);
        },
        visibleSearchRanges(chunk, ranges) {
            const doc = chunk?.element.ownerDocument;
            return doc ? ranges.filter(offsets => isSearchHitVisible(doc, chunk.nodes, offsets)) : [];
        },
        highlight(line, offsets) {
            const chunk = current?.chunks[line];
            if (!chunk) return null;
            const stage = current.stage;
            // Clear a prior fragment without jumping back to the block start.
            // Progress must describe the new viewport, not a long paragraph's head.
            stage.goTo({ progression: stage.getPosition().progression });
            current.pin = null;
            const clear = paintSearchHit(stage.document, chunk.nodes, offsets);
            if (clear) {
                const position = stage.getPosition();
                current.pin = { line, progress: position.progression, offset: offsetIn(chunk) };
                bookProgress(position, true);
            }
            return clear;
        },
    };
    signal.throwIfAborted();
    signal.addEventListener("abort", dispose, { once: true });
    window.addEventListener("pagehide", flush);
    try {
        const saved = readEpubPosition(getBookId());
        const savedIndex = saved
            ? chapters.findIndex(
                  (ch) => ch.path === saved.path && (ch.occurrence ?? 0) === saved.occurrence,
              )
            : -1;
        const start =
            savedIndex >= 0
                ? savedIndex
                : Math.max(
                      0,
                      chapters.findIndex((ch) => ch.linear !== false),
                  );
        if (!(await show(start, savedIndex >= 0 ? saved : undefined))) {
            signal.throwIfAborted();
            throw new Error("EPUB chapter could not be opened");
        }
        return session;
    } catch (e) {
        dispose();
        throw e;
    }
}
