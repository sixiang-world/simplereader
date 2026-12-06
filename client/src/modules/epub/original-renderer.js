/** A disposable, offline, script-free spine item. No publisher DOM is adopted into the app. */
import { checkEpubAbort } from '../../../../shared/core/file/epub-budget.js';
import { prepareOriginalDocument } from './original-document.js';
import { openOriginalPublication } from './original-publication.js';
import { withOriginalSpread } from './original-spread.js';
import { bindEpubImageViewer } from '../reader/epub-image-viewer.js';
export { openOriginalPublication };

const clamp = v => Math.max(0, Math.min(1, Number(v) || 0));
const abortError = () => new DOMException('Chapter closed', 'AbortError');

function scrollAxis(doc) {
    const root = doc.scrollingElement || doc.documentElement;
    const win = doc.defaultView;
    const rootStyle = win.getComputedStyle(root);
    const style = win.getComputedStyle(doc.body || root);
    const vertical = [style.writingMode, rootStyle.writingMode].find(v => /^(vertical|sideways)/.test(v));
    // Wide tables in an otherwise vertical-scrolling book should not change its progress axis.
    const horizontal = !!vertical || (root.scrollHeight <= root.clientHeight + 1 && root.scrollWidth > root.clientWidth + 1);
    return { root, horizontal, vertical, sign: horizontal && (vertical ? vertical.endsWith('-rl') : rootStyle.direction === 'rtl') ? -1 : 1,
        length: Math.max(0, horizontal ? root.scrollWidth - root.clientWidth : root.scrollHeight - root.clientHeight) };
}
// Give focused nested lists, tables and media widgets the browser's normal scrolling.
function takesOwnScroll(doc, target) {
    for (let el = target?.closest?.('*'); el && el !== doc.documentElement && el !== doc.body; el = el.parentElement) {
        if (el.matches('input,select,textarea,video,audio') || el.isContentEditable) return true;
        const style = doc.defaultView.getComputedStyle(el);
        const scrollable = axis => /^(?:auto|scroll|overlay)$/.test(style[`overflow${axis}`]);
        if ((el.scrollHeight > el.clientHeight + 1 && scrollable('Y')) ||
            (el.scrollWidth > el.clientWidth + 1 && scrollable('X'))) return true;
    }
    return false;
}
function bindVerticalScrolling(doc, options, onMove) {
    const win = doc.defaultView;
    function positionBy(target, amount) {
        const { root, vertical, sign, length } = scrollAxis(doc);
        if (!vertical || length < 1 || !amount) return false;
        if (takesOwnScroll(doc, target)) return false;
        const before = root.scrollLeft;
        const origin = Math.sign(before) || sign;
        const next = Math.max(0, Math.min(length, Math.abs(before) + amount));
        root.scrollLeft = origin * next;
        // A book declaring vertical writing on body rather than html can have the opposite scroll origin.
        if (!before && !root.scrollLeft && next > 1) root.scrollLeft = -origin * next;
        if (root.scrollLeft !== before) onMove();
        return true;
    }
    doc.addEventListener('wheel', event => {
        if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const mode = event.deltaMode;
        if (event.deltaX || !event.deltaY) return;
        const unit = mode === 1 ? parseFloat(win.getComputedStyle(doc.body).lineHeight) || 16 : mode === 2 ? win.innerWidth : 1;
        if (positionBy(event.target, event.deltaY * unit)) event.preventDefault();
    }, { ...options, passive: false });
    doc.addEventListener('keydown', event => {
        if (event.defaultPrevented || event.key !== ' ' || event.ctrlKey || event.metaKey || event.altKey ||
            event.target?.closest?.('a,button,input,select,textarea,summary,video,audio,[contenteditable="true"]')) return;
        if (positionBy(event.target, win.innerWidth * .9 * (event.shiftKey ? -1 : 1))) event.preventDefault();
    }, options);
}
function findId(doc, fragment) {
    return doc.getElementById(fragment) || Array.from(doc.getElementsByName(fragment)).find(el => el.localName === 'a');
}

async function prepareSingle(pkg, index, { signal } = {}) {
    checkEpubAbort(signal);
    const pub = await openOriginalPublication(pkg, { signal });
    const item = typeof index === 'number' ? pub.spine[index] : pub.getAuxiliaryItem(index);
    const input = await pub.getDocument(index, { signal });
    const bundle = await prepareOriginalDocument({ ...input, resolveHref: pub.resolve, readResource: pub.readResource, signal,
        limits: pkg.limits, checkDocument: doc => pkg.zip.checkDocument(doc) });
    let canvas = null, zoom = 'fit', scale = 1, loadTimeout, spreadSide = '';
    let frame = null, shell = null, searchDoc = null, viewport = bundle.viewport, ready = false, disposed = false;
    let onLocation, resize, unbindImages, rejectLoad, pendingScroll = 0, activeFragment = '';
    let cleanup = null;
    function dispose() {
        if (disposed) return;
        disposed = true;
        clearTimeout(loadTimeout);
        signal?.removeEventListener('abort', dispose);
        if (rejectLoad) rejectLoad(abortError());
        cleanup?.abort();
        resize?.disconnect();
        if (pendingScroll) frame?.ownerDocument.defaultView.cancelAnimationFrame(pendingScroll);
        unbindImages?.();
        shell?.remove();
        bundle.dispose();
        canvas = shell = frame = searchDoc = cleanup = onLocation = null;
    }
    signal?.addEventListener('abort', dispose, { once: true });
    if (signal?.aborted) { dispose(); throw abortError(); }
    function getPosition() {
        let progression = 0;
        if (ready && frame?.contentDocument && item.layout !== 'fixed') {
            const { root, horizontal, length } = scrollAxis(frame.contentDocument);
            const offset = horizontal ? root.scrollLeft : root.scrollTop;
            progression = length ? clamp(Math.abs(offset) / length) : 0;
        }
        return { path: item.path, occurrence: item.occurrence, fragment: activeFragment, progression };
    }
    function goTo(locator = {}) {
        const doc = frame?.contentDocument;
        if (!ready || !doc) return false;
        const target = locator.fragment && findId(doc, locator.fragment);
        if (target) {
            activeFragment = locator.fragment;
            if (item.layout !== 'fixed') target.scrollIntoView({ behavior: 'instant', block: 'start', inline: 'nearest' });
            return true;
        }
        if (!Number.isFinite(locator.progression)) return false;
        activeFragment = '';
        if (item.layout === 'fixed') return true;
        const { root, horizontal, sign, length } = scrollAxis(doc);
        const next = clamp(locator.progression) * length;
        if (horizontal) {
            root.scrollLeft = sign * next;
            // If body, not html, establishes a vertical-rl formatting context, some engines use a positive scroll origin.
            if (next > 1 && !root.scrollLeft) root.scrollLeft = -sign * next;
        } else root.scrollTop = next;
        return true;
    }
    // One logical screen with a little overlap keeps the last visible lines in view.
    // Use the same axis/origin as saved positions, including vertical-rl scrolling.
    function scrollScreen(delta) {
        const doc = frame?.contentDocument;
        if (!ready || !doc || item.layout === 'fixed') return false;
        const { root, horizontal, sign, length } = scrollAxis(doc);
        const offset = horizontal ? root.scrollLeft : root.scrollTop;
        const distance = Math.abs(offset);
        if ((delta > 0 ? length - distance : distance) <= 1) return false;
        const size = horizontal ? root.clientWidth : root.clientHeight;
        const next = Math.min(length, Math.max(0, distance + delta * Math.max(1, size * .9)));
        activeFragment = '';
        if (horizontal) {
            const origin = Math.sign(offset) || sign;
            root.scrollTo({ left: origin * next, behavior: 'instant' });
            if (!offset && !root.scrollLeft && next > 1) root.scrollTo({ left: -origin * next, behavior: 'instant' });
        } else root.scrollTo({ top: next, behavior: 'instant' });
        return true;
    }
    function fit() {
        if (!shell || !frame || item.layout !== 'fixed') return;
        const width = shell.clientWidth, height = shell.clientHeight;
        if (!width || !height) return;
        const w = viewport?.width > 0 ? viewport.width : width, h = viewport?.height > 0 ? viewport.height : height;
        scale = zoom === 'fit' ? Math.min(width / w, height / h) : zoom === 'width' ? width / w : zoom;
        const canvasW = Math.max(width, Math.ceil(w * scale)), canvasH = Math.max(height, Math.ceil(h * scale));
        Object.assign(canvas.style, { width: `${canvasW}px`, height: `${canvasH}px` });
        const inset = Math.max(0, canvasW - w * scale);
        const left = spreadSide === 'left' ? inset : spreadSide === 'right' ? 0 : inset / 2;
        Object.assign(frame.style, { width: `${w}px`, height: `${h}px`, left: `${left}px`,
            top: `${(canvasH - h * scale) / 2}px`, transform: `scale(${scale})` });
    }
    function setZoom(value) {
        if (disposed || item.layout !== 'fixed') return false;
        if (value !== 'fit' && value !== 'width' && (!Number.isFinite(value) || value <= 0)) return false;
        zoom = typeof value === 'number' ? Math.min(8, Math.max(.05, value)) : value;
        if (shell) shell.style.overflow = zoom === 'fit' ? 'hidden' : 'auto';
        fit();
        return true;
    }
    async function mount(host, options = {}) {
        if (disposed) throw abortError();
        if (frame) throw new Error('EPUB chapter is already mounted');
        const owner = host.ownerDocument;
        cleanup = new owner.defaultView.AbortController();
        onLocation = options.onLocation;
        shell = owner.createElement('div');
        shell.className = 'epub-original-stage';
        shell.style.cssText = 'position:relative;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;isolation:isolate;';
        frame = owner.createElement('iframe');
        frame.dataset.epubOriginal = '';
        frame.dataset.layout = item.layout;
        frame.dataset.pageSpread = item.pageSpread;
        frame.title = pub.toc.find(e => e.path === item.path)?.label || pub.metadata?.title || 'EPUB';
        // No allow-scripts, popups, downloads, forms or top-navigation. CSP and local resource filtering are independent layers.
        frame.setAttribute('sandbox', 'allow-same-origin');
        frame.referrerPolicy = 'no-referrer';
        frame.style.cssText = 'border:0;margin:0;display:block;width:100%;height:100%;max-width:none;max-height:none;transform-origin:top left;background:white;color-scheme:light;';
        if (item.layout === 'fixed') { frame.style.position = 'absolute'; frame.setAttribute('scrolling', 'no'); }
        try {
            const loaded = new Promise((resolve, reject) => {
                rejectLoad = reject;
                loadTimeout = setTimeout(() => reject(new Error('Timed out mounting EPUB chapter')), 30000);
                frame.addEventListener('load', () => {
                    if (!disposed && frame?.contentDocument?.URL === 'about:srcdoc') resolve();
                }, { signal: cleanup.signal });
                frame.addEventListener('error', () => reject(new Error('Could not mount original EPUB chapter')), { once: true, signal: cleanup.signal });
            });
            frame.srcdoc = bundle.html;
            if (item.layout === 'fixed') {
                canvas = owner.createElement('div');
                canvas.style.cssText = 'position:relative;overflow:hidden;';
                canvas.append(frame); shell.append(canvas);
            } else shell.append(frame);
            host.append(shell);
            fit();
            await loaded;
            clearTimeout(loadTimeout);
            rejectLoad = null;
            checkEpubAbort(signal);
            if (disposed) throw abortError();
            const doc = frame.contentDocument;
            const opts = { capture: true, signal: cleanup.signal };
            function navigate(event) {
                const anchor = event.target?.closest?.('a');
                if (!anchor) return;
                event.preventDefault();
                if (event.type === 'auxclick') return;
                const path = anchor.getAttribute('data-epub-path');
                if (!path) return;
                const fragment = anchor.getAttribute('data-epub-fragment') || '';
                if (path === item.path && fragment && findId(doc, fragment)) {
                    const finish = options.onBeforeLocalJump?.();
                    if (goTo({ fragment })) { onLocation?.(getPosition()); finish?.(); }
                    return;
                }
                options.onNavigate?.({ path, fragment, ...(path === item.path ? { occurrence: item.occurrence } : {}) });
            }
            doc.addEventListener('click', navigate, opts);
            doc.addEventListener('auxclick', navigate, opts);
            if (options.onKeyDown) doc.addEventListener('keydown', event => {
                if ((event.key === 'PageUp' || event.key === 'PageDown') && takesOwnScroll(doc, event.target)) return;
                options.onKeyDown(event);
            }, opts);
            unbindImages = bindEpubImageViewer(doc, { hostDocument: owner, original: true });
            // An explicit fragment is valid until a human scrolls away; programmatic restoration must not erase it.
            for (const name of ['wheel', 'touchmove', 'pointerdown', 'keydown']) doc.addEventListener(name, () => { activeFragment = ''; }, { ...opts, passive: true });
            doc.addEventListener('scroll', () => {
                if (!onLocation || pendingScroll) return;
                pendingScroll = owner.defaultView.requestAnimationFrame(() => { pendingScroll = 0; if (!disposed) onLocation(getPosition()); });
            }, { ...opts, passive: true });
            if (item.layout === 'fixed') {
                doc.addEventListener('wheel', event => {
                    if (event.ctrlKey || event.metaKey) { event.preventDefault(); setZoom(scale * (event.deltaY < 0 ? 1.15 : 1/1.15)); options.onZoom?.(zoom); }
                    else if (zoom !== 'fit') { event.preventDefault(); shell.scrollBy(event.deltaX,event.deltaY); }
                }, { ...opts, passive: false });
                doc.addEventListener('keydown', event => {
                    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
                        (event.shiftKey && event.key !== '+') || event.target?.closest?.('button,input,select,textarea,[contenteditable=true]')) return;
                    const v = ['+','='].includes(event.key) ? scale * 1.25 : event.key === '-' ? scale / 1.25 : event.key === '0' ? 'fit' : null;
                    if (v !== null) { event.preventDefault(); setZoom(v); options.onZoom?.(zoom); }
                }, opts);
                // For a raster spine item, its intrinsic size is the fixed page's coordinate system.
                const image = doc.images[0];
                if (!viewport && item.mediaType.startsWith('image/') && image?.naturalWidth && image?.naturalHeight) {
                    viewport = { width: image.naturalWidth, height: image.naturalHeight };
                }
                resize = new owner.defaultView.ResizeObserver(fit);
                resize.observe(shell);
                fit();
            } else bindVerticalScrolling(doc, opts, () => { activeFragment = ''; });
            ready = true;
            return stage;
        } catch (error) { rejectLoad = null; dispose(); throw error; }
    }
    function jumpViewport() {
        const root = item.layout === 'fixed' ? shell : frame.contentDocument.scrollingElement;
        return { x: root.scrollLeft, y: root.scrollTop, width: root.scrollWidth, height: root.scrollHeight,
            viewportW: root.clientWidth, viewportH: root.clientHeight, zoom: item.layout === 'fixed' ? zoom : null };
    }
    function restoreViewport(snapshot) {
        const root = item.layout === 'fixed' ? shell : frame.contentDocument.scrollingElement;
        activeFragment = '';
        root.scrollTo({ left: snapshot.x, top: snapshot.y, behavior: 'instant' });
    }
    const stage = { layout: item.layout, item, mount, dispose, getPosition, goTo, scrollScreen, jumpViewport, restoreViewport, setZoom, getZoom: () => zoom, setSpreadSide(side) { spreadSide = side; fit(); },
        get frame() { return frame; }, get document() { return ready ? frame?.contentDocument ?? null : null; },
        get viewport() { return viewport; },
        getSearchDocument() {
            if (disposed) throw abortError();
            searchDoc ??= new DOMParser().parseFromString(bundle.html, 'text/html');
            return searchDoc;
        },
    };
    return stage;
}


export async function getOriginalSearchDocument(pkg, index, { signal } = {}) {
    const pub = await openOriginalPublication(pkg, { signal });
    const input = await pub.getDocument(index, { signal });
    // Use exactly the same passive DOM model as display. No CSS, font, image, or media reads here.
    const bundle = await prepareOriginalDocument({ ...input, resolveHref: pub.resolve, readResource: async () => null,
        textOnly: true, signal, limits: pkg.limits });
    try { checkEpubAbort(signal); return new DOMParser().parseFromString(bundle.html, 'text/html'); }
    finally { bundle.dispose(); }
}

export async function prepareOriginalChapter(pkg, index, { signal } = {}) {
    const pub = await openOriginalPublication(pkg, { signal });
    const primary = await prepareSingle(pkg, index, { signal });
    return withOriginalSpread(primary, pub, index, signal, (i, readSignal) => prepareSingle(pkg, i, { signal: readSignal }));
}


/** Off-spine XHTML/SVG documents, such as endnotes. This never mutates numbering, spine order or reading history. */
export async function prepareOriginalResource(pkg, path, { signal } = {}) {
    if (typeof path !== 'string') throw new TypeError('Expected a local EPUB resource path');
    return prepareSingle(pkg, path, { signal });
}
