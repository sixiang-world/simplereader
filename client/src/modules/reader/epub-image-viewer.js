/** Host-owned image viewer for EPUB chapters. No fetches, scripts in the book, or reader state changes. */
const activeViews = new WeakMap();
const allowedDataImage = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml);base64,/i;
const localized = {
    en: { open: "View larger image", title: "Illustration", close: "Close", fit: "Fit to screen", actual: "Actual size",
        smaller: "Zoom out", larger: "Zoom in", canvas: "Scrollable image area" },
    "zh-Hans": { open: "查看大图", title: "插图", close: "关闭", fit: "适应屏幕", actual: "原始大小",
        smaller: "缩小", larger: "放大", canvas: "可滚动的图片区域" },
    "zh-Hant": { open: "查看大圖", title: "插圖", close: "關閉", fit: "適應螢幕", actual: "原始大小",
        smaller: "縮小", larger: "放大", canvas: "可捲動的圖片區域" },
};

function displayStrings(host, overrides) {
    const { dataset, lang } = host.documentElement;
    const preferred = dataset.lang || lang || "zh";
    const key = /^en(?:-|$)/i.test(preferred) ? "en"
        : /(?:^|-)zh(?:-Hant|-TW|-HK|-MO)(?:-|$)/i.test(preferred) ? "zh-Hant" : "zh-Hans";
    return { ...localized[key], ...overrides };
}

function element(doc, tag, className, text) {
    const el = doc.createElement(tag);
    if (className) el.className = `epub-image-viewer${className}`;
    if (text) el.textContent = text;
    if (tag === "button") el.type = "button";
    return el;
}

function localSource(image, host) {
    const src = image.currentSrc || image.src;
    if (allowedDataImage.test(src)) return src;
    if (src?.startsWith("blob:")) {
        try {
            if (new URL(src).origin === host.location.origin) return src;
        } catch { /* An invalid source is not viewable. */ }
    }
    return null;
}

function magnifyingGlass(doc) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = doc.createElementNS(ns, "path");
    path.setAttribute("d", "M15.5 15.5 21 21M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM8.5 11h5M11 8.5v5");
    svg.append(path);
    return svg;
}

function showImage(host, source, src, labels, invoker, finished) {
    activeViews.get(host)?.();
    const win = host.defaultView;
    const dialog = element(host, "dialog");
    dialog.className = "epub-image-viewer";
    if (typeof dialog.showModal !== "function") return;
    dialog.setAttribute("aria-label", labels.title);
    const controls = element(host, "div", "__controls");
    const caption = element(host, "span", "__caption", source.alt.trim() || labels.title);
    const fit = element(host, "button", "", labels.fit);
    const actual = element(host, "button", "", labels.actual);
    const smaller = element(host, "button", "", "−");
    const larger = element(host, "button", "", "+");
    const percentage = element(host, "output", "__percentage");
    const close = element(host, "button", "__close", "×");
    const label = (el, text) => { el.title = text; el.setAttribute("aria-label", text); };
    label(smaller, labels.smaller);
    label(larger, labels.larger);
    label(close, labels.close);
    controls.append(caption, fit, actual, smaller, percentage, larger, close);

    const viewport = element(host, "div", "__viewport");
    viewport.tabIndex = 0;
    viewport.setAttribute("role", "region");
    viewport.setAttribute("aria-label", labels.canvas);
    const stage = element(host, "div", "__stage");
    const image = element(host, "img", "__image");
    image.alt = source.alt;
    image.draggable = false;
    image.src = src;
    stage.append(image);
    viewport.append(stage);
    dialog.append(controls, viewport);
    host.body.append(dialog);

    const width = source.naturalWidth;
    const height = source.naturalHeight;
    const maximum = Math.max(1, Math.min(8, 24000 / Math.max(width, height)));
    let mode = "fit";
    let scale = 1;
    let fitScale = 1;
    let pointer;
    let done = false;
    const cleanup = (restore = true) => {
        if (done) return;
        done = true;
        win.removeEventListener("resize", update);
        dialog.remove();
        if (activeViews.get(host) === cleanup) activeViews.delete(host);
        if (restore) {
            const focus = invoker?.isConnected ? invoker : source;
            if (focus.isConnected) focus.focus({ preventScroll: true });
        }
        finished();
    };

    function update() {
        fitScale = Math.min(1, (viewport.clientWidth - 8) / width, (viewport.clientHeight - 8) / height);
        scale = mode === "fit" ? Math.max(.0001, fitScale) : mode === "actual" ? 1 : scale;
        image.style.width = `${Math.max(1, Math.round(width * scale))}px`;
        image.style.height = `${Math.max(1, Math.round(height * scale))}px`;
        viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
        viewport.scrollTop = (viewport.scrollHeight - viewport.clientHeight) / 2;
        viewport.classList.toggle("epub-image-viewer__viewport--pannable",
            viewport.scrollWidth > viewport.clientWidth || viewport.scrollHeight > viewport.clientHeight);
        fit.setAttribute("aria-pressed", String(mode === "fit"));
        actual.setAttribute("aria-pressed", String(mode === "actual"));
        percentage.textContent = `${Math.max(1, Math.round(scale * 100))}%`;
        smaller.disabled = scale <= Math.min(.25, fitScale);
        larger.disabled = scale >= maximum;
    }

    function zoom(delta) {
        mode = "manual";
        scale = Math.min(maximum, Math.max(Math.min(.25, fitScale), scale * delta));
        update();
    }
    fit.onclick = () => { mode = "fit"; update(); };
    actual.onclick = () => { mode = "actual"; update(); };
    smaller.onclick = () => zoom(1 / 1.3);
    larger.onclick = () => zoom(1.3);
    close.onclick = () => dialog.close();
    dialog.addEventListener("close", () => cleanup());
    dialog.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        dialog.close();
    }, true);
    viewport.addEventListener("pointerdown", (event) => {
        if (event.pointerType !== "mouse" || event.button !== 0 || event.target !== image ||
            !viewport.classList.contains("epub-image-viewer__viewport--pannable")) return;
        pointer = { id: event.pointerId, x: event.clientX, y: event.clientY,
            left: viewport.scrollLeft, top: viewport.scrollTop };
        viewport.setPointerCapture(event.pointerId);
        viewport.classList.add("epub-image-viewer__viewport--dragging");
        event.preventDefault();
    });
    viewport.addEventListener("pointermove", (event) => {
        if (pointer?.id !== event.pointerId) return;
        viewport.scrollLeft = pointer.left + pointer.x - event.clientX;
        viewport.scrollTop = pointer.top + pointer.y - event.clientY;
    });
    viewport.addEventListener("lostpointercapture", () => {
        pointer = undefined;
        viewport.classList.remove("epub-image-viewer__viewport--dragging");
    });

    try { dialog.showModal(); }
    catch {
        cleanup(false);
        return;
    }
    activeViews.set(host, cleanup);
    win.addEventListener("resize", update);
    update();
    close.focus({ preventScroll: true });
    return cleanup;
}

/**
 * Bind only already-loaded EPUB IMG resources (not links, controls or small icons).
 * Pass a reader container in legacy mode, or an inert same-origin chapter document
 * with { original:true, hostDocument } for original layout. Returns a disposer.
 */
export function bindEpubImageViewer(root, { original = false, hostDocument, labels } = {}) {
    if (!root) return () => {};
    const doc = root.ownerDocument ?? root;
    const host = hostDocument ?? doc;
    const win = host.defaultView;
    const frame = host !== doc ? doc.defaultView?.frameElement : null;
    if (!win || !host.body || !doc.defaultView) return () => {};
    const strings = () => displayStrings(host, labels);
    const targetSelector = original ? "img" : '[data-source="epub"] img';
    const viewButtons = new Map();
    const imageTabs = new Set();
    const tracked = new Set();
    const inView = new Set();
    let overlay = null;
    let renderId = 0;
    let stopView;
    let disposed = false;

    function frameMetrics() {
        const rect = frame?.getBoundingClientRect();
        const sx = rect && frame.offsetWidth ? rect.width / frame.offsetWidth : 1;
        const sy = rect && frame.offsetHeight ? rect.height / frame.offsetHeight : 1;
        return { rect, sx, sy };
    }
    function eligible(image, { sx, sy } = frameMetrics()) {
        if (!image?.matches?.(targetSelector) || !root.contains(image) || image.closest("a[href],button,[role='button']") ||
            !image.complete || !image.naturalWidth || !image.naturalHeight || !localSource(image, host)) return false;
        const r = image.getBoundingClientRect(), width = r.width * sx, height = r.height * sy;
        return Math.min(width, height) >= 45 && Math.max(width, height) >= 120;
    }
    function launch(image, invoker) {
        if (!eligible(image)) return false;
        stopView = showImage(host, image, localSource(image, host), strings(), invoker, () => { stopView = undefined; });
        return !!stopView;
    }
    function schedule() {
        if (disposed || renderId) return;
        renderId = win.requestAnimationFrame(() => {
            renderId = 0;
            render();
        });
    }
    function untrack(image) {
        tracked.delete(image);
        inView.delete(image);
        observer?.unobserve(image);
        viewButtons.get(image)?.remove();
        viewButtons.delete(image);
        if (imageTabs.delete(image) && image.getAttribute("tabindex") === "0") image.removeAttribute("tabindex");
    }
    function refresh() {
        const found = new Set(root.querySelectorAll(targetSelector));
        for (const image of tracked) if (!found.has(image)) untrack(image);
        for (const image of found) {
            if (tracked.has(image)) continue;
            tracked.add(image);
            if (observer) observer.observe(image);
            else inView.add(image);
        }
        schedule();
    }
    function render() {
        const metrics = frameMetrics();
        const { rect: frameRect, sx, sy } = metrics;
        const rootRect = root.nodeType === 1 ? root.getBoundingClientRect() : null;
        const label = strings().open;
        const keep = new Set();
        for (const image of inView) {
            if (keep.size >= 12 || !eligible(image, metrics)) continue;
            const r = image.getBoundingClientRect();
            const dx = frameRect ? frameRect.left + frame.clientLeft * sx : 0;
            const dy = frameRect ? frameRect.top + frame.clientTop * sy : 0;
            const left = Math.max(r.left * sx + dx, frameRect?.left ?? 0, rootRect?.left ?? 0);
            const right = Math.min(r.right * sx + dx, frameRect?.right ?? win.innerWidth, rootRect?.right ?? win.innerWidth, win.innerWidth);
            const top = Math.max(r.top * sy + dy, frameRect?.top ?? 0, rootRect?.top ?? 0, 0);
            const bottom = Math.min(r.bottom * sy + dy, frameRect?.bottom ?? win.innerHeight, rootRect?.bottom ?? win.innerHeight, win.innerHeight);
            if (right - left < 50 || bottom - top < 50) continue;
            const css = doc.defaultView.getComputedStyle(image);
            if (css.visibility !== "visible" || css.opacity === "0") continue;
            keep.add(image);
            if (!image.hasAttribute("tabindex")) {
                image.tabIndex = 0;
                imageTabs.add(image);
            }
            let button = viewButtons.get(image);
            if (!button) {
                if (!overlay) {
                    overlay = element(host, "div", "__tools");
                    host.body.append(overlay);
                }
                button = element(host, "button", "__trigger");
                button.tabIndex = -1; // The image itself is keyboard accessible.
                button.append(magnifyingGlass(host));
                button.addEventListener("click", () => launch(image, button));
                viewButtons.set(image, button);
                overlay.append(button);
            }
            if (button.title !== label) {
                button.title = label;
                button.setAttribute("aria-label", image.alt ? `${label}: ${image.alt}` : label);
            }
            button.style.left = `${Math.round(right - 47)}px`;
            button.style.top = `${Math.round(top + 3)}px`;
        }
        for (const [image, button] of viewButtons) {
            if (keep.has(image)) continue;
            button.remove();
            viewButtons.delete(image);
        }
    }
    const observer = win.IntersectionObserver ? new win.IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (!tracked.has(entry.target)) continue;
            if (entry.isIntersecting) inView.add(entry.target);
            else inView.delete(entry.target);
        }
        schedule();
    }) : null;

    const changes = new win.MutationObserver(refresh);
    changes.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "srcset"] });
    const hostChanges = new win.MutationObserver(schedule);
    hostChanges.observe(host.documentElement, { attributes: true, attributeFilter: ["data-lang", "lang"] });
    // Fixed-layout zoom updates the frame's CSS transform without resizing
    // the window or necessarily crossing an IntersectionObserver threshold.
    if (frame) hostChanges.observe(frame, { attributes: true, attributeFilter: ["style", "class"] });
    const trigger = (event) => {
        if (event.type === "keydown" && (event.key !== "Enter" || event.repeat || event.altKey || event.ctrlKey || event.metaKey)) return;
        // A touch tap opens only through the explicit button, never incidentally while paging.
        if (event.type === "dblclick" && event.sourceCapabilities?.firesTouchEvents) return;
        if (launch(event.target, event.target)) {
            event.preventDefault();
            event.stopPropagation();
        }
    };
    const hooks = [
        [root, "dblclick", trigger], [root, "keydown", trigger], [root, "load", schedule],
        [doc, "scroll", schedule], [win, "resize", schedule],
        ...(host === doc ? [] : [[host, "scroll", schedule]]),
    ];
    for (const [target, type, listener] of hooks) target.addEventListener(type, listener, true);
    refresh();
    return () => {
        if (disposed) return;
        disposed = true;
        changes.disconnect();
        hostChanges.disconnect();
        observer?.disconnect();
        if (renderId) win.cancelAnimationFrame(renderId);
        for (const [target, type, listener] of hooks) target.removeEventListener(type, listener, true);
        stopView?.(false);
        for (const image of tracked) untrack(image);
        overlay?.remove();
    };
}
