// A match is a span of offsets in the worker's projection, not a paragraph.
// Keep independent ranges per text node: excluded ruby annotations, inline
// markup and an author's own selection must not be rewritten by search.
const hitName = "easyreader-search-hit";
const styled = new WeakSet();

function installStyles(doc) {
    if (styled.has(doc)) return;
    const sheet = doc.createElement("style");
    sheet.textContent = `::highlight(${hitName}) { background-color: #ffca53; color: #19140c; }
        [data-search-highlight-image] { outline: 3px solid #e38a00 !important; outline-offset: -3px; }`;
    doc.head.append(sheet);
    styled.add(doc);
}

function usefulRect(item) {
    let edge = null;
    for (const r of item.getClientRects()) {
        if (r.width && r.height) return r;
        // Missing or zero-advance glyphs can still expose a real line or
        // column position. They are not equivalent to author-hidden text.
        if (!edge && item.startContainer && (r.width || r.height)) edge = r;
    }
    return edge;
}

// Re-read the actual glyph rectangle after scrolling each nested scroller.
// A fixed-layout iframe may also be zoomed and panned by its outer stage.
function reveal(doc, element, read) {
    const win = doc.defaultView;
    const root = doc.scrollingElement || doc.documentElement;
    const delta = (start, end, low, high) =>
        start < low || end > high ? start - (low + (high - low) * 0.25) : 0;
    for (let el = element; el; el = el.parentElement) {
        const isRoot = el === root;
        const style = !isRoot && win.getComputedStyle(el);
        const scrollX = el.scrollWidth > el.clientWidth + 1 && (isRoot || /auto|scroll|hidden/.test(style.overflowX));
        const scrollY = el.scrollHeight > el.clientHeight + 1 && (isRoot || /auto|scroll|hidden/.test(style.overflowY));
        if (scrollX || scrollY) {
            const rect = read();
            if (!rect) return;
            const box = isRoot ? { left: 0, top: 0 } : el.getBoundingClientRect();
            const x = box.left + (isRoot ? 0 : el.clientLeft), y = box.top + (isRoot ? 0 : el.clientTop);
            const left = scrollX ? delta(rect.left, rect.right, x, x + el.clientWidth) : 0;
            const top = scrollY ? delta(rect.top, rect.bottom, y, y + el.clientHeight) : 0;
            if (left || top) el.scrollBy({ left, top, behavior: "instant" });
        }
        if (isRoot) break;
    }
    const frame = win.frameElement;
    if (frame) reveal(frame.ownerDocument, frame.parentElement, () => {
        const r = read();
        if (!r) return null;
        const box = frame.getBoundingClientRect();
        const sx = box.width / Math.max(1, frame.offsetWidth), sy = box.height / Math.max(1, frame.offsetHeight);
        const x = box.left + frame.clientLeft * sx, y = box.top + frame.clientTop * sy;
        return { left: x + r.left * sx, right: x + r.right * sx, top: y + r.top * sy, bottom: y + r.bottom * sy };
    });
}

// Fallback for engines without CSS Custom Highlight. Paint a noninteractive
// layer, never temporary inline tags or Selection in the author's document.
function overlay(doc, ranges) {
    const win = doc.defaultView;
    const layer = doc.createElement("div");
    layer.setAttribute("aria-hidden", "true");
    layer.dataset.searchHitOverlay = "";
    layer.style.cssText = "position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:2147483646";
    doc.body.append(layer);
    let frame;
    function paint() {
        frame = 0;
        layer.replaceChildren();
        let count = 0;
        for (const range of ranges) for (const r of range.getClientRects()) {
            if (r.bottom < 0 || r.right < 0 || r.left > win.innerWidth || r.top > win.innerHeight || (!r.width && !r.height)) continue;
            const tile = doc.createElement("span");
            const width = Math.max(2, r.width), height = Math.max(2, r.height);
            const left = r.width < 2 ? Math.max(0, Math.min(r.left, win.innerWidth - width)) : r.left;
            const top = r.height < 2 ? Math.max(0, Math.min(r.top, win.innerHeight - height)) : r.top;
            const alpha = r.width && r.height ? .48 : .65;
            tile.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px;background:rgba(255,180,0,${alpha});pointer-events:none`;
            layer.append(tile);
            if (++count >= 256) return;
        }
    }
    const refresh = () => { if (!frame) frame = win.requestAnimationFrame(paint); };
    paint();
    doc.addEventListener("scroll", refresh, true);
    win.addEventListener("resize", refresh);
    return () => {
        doc.removeEventListener("scroll", refresh, true);
        win.removeEventListener("resize", refresh);
        win.cancelAnimationFrame(frame);
        layer.remove();
    };
}

function locateHit(doc, nodes, [start, end], spacedAlts) {
    const ranges = [], images = [], pieces = [];
    let offset = 0;
    for (const node of nodes) {
        const isText = node.nodeType === Node.TEXT_NODE;
        if (!isText && spacedAlts) offset++;
        const length = isText ? node.length : (node.getAttribute("alt") || "").length;
        if (offset < end && offset + length > start && length) {
            const element = isText ? node.parentElement : node;
            const win = doc.defaultView;
            // A legal CSS visibility override on a descendant still counts.
            // Geometry alone does not exclude visibility:hidden.
            if (!element || win.getComputedStyle(element).visibility !== "visible") return null;
            for (let parent = element; parent; parent = parent.parentElement) {
                const style = win.getComputedStyle(parent);
                if (style.display === "none" || style.contentVisibility === "hidden") return null;
            }
            if (isText) {
                const range = doc.createRange();
                range.setStart(node, Math.max(0, start - offset));
                range.setEnd(node, Math.min(length, end - offset));
                ranges.push(range);
                pieces.push(range);
            } else {
                images.push(node);
                pieces.push(node);
            }
        }
        offset += length;
        if (offset >= end) break;
    }
    const first = pieces.find(piece => usefulRect(piece));
    return first ? { first, pieces, ranges, images } : null;
}

export function isSearchHitVisible(doc, nodes, offsets) {
    return locateHit(doc, nodes, offsets, false) !== null;
}

export function paintSearchHit(doc, nodes, offsets, spacedAlts = false) {
    const hit = locateHit(doc, nodes, offsets, spacedAlts);
    if (!hit) return null;
    const { first, pieces, ranges, images } = hit;
    const readHit = () => {
        const head = usefulRect(first);
        if (!head) return null;
        let { left, top, right, bottom } = head;
        for (const piece of pieces) {
            const rect = piece.getBoundingClientRect();
            if ((!rect.width || !rect.height) && !(piece.startContainer && (rect.width || rect.height))) continue;
            left = Math.min(left, rect.left); right = Math.max(right, rect.right);
            top = Math.min(top, rect.top); bottom = Math.max(bottom, rect.bottom);
        }
        // Keep a short wrapped match together; a regex may also match many
        // screens, in which case bring its beginning into view.
        if (right - left > doc.defaultView.innerWidth) { left = head.left; right = head.right; }
        if (bottom - top > doc.defaultView.innerHeight) { top = head.top; bottom = head.bottom; }
        return { left, top, right, bottom };
    };
    reveal(doc, first.startContainer?.parentElement || first, readHit);
    installStyles(doc);
    for (const image of images) image.dataset.searchHighlightImage = "";
    const win = doc.defaultView;
    const registry = win.CSS?.highlights;
    let clearMarker;
    if (ranges.length && registry && win.Highlight) {
        const highlight = new win.Highlight();
        for (const range of ranges) highlight.add(range);
        registry.set(hitName, highlight);
        // CSS highlights have no painted area for zero-advance glyphs.
        const edges = ranges.filter(range => {
            const rect = usefulRect(range);
            return rect && (!rect.width || !rect.height);
        });
        if (edges.length) clearMarker = overlay(doc, edges);
    } else if (ranges.length) clearMarker = overlay(doc, ranges);
    return () => {
        registry?.delete(hitName);
        clearMarker?.();
        for (const image of images) delete image.dataset.searchHighlightImage;
    };
}
