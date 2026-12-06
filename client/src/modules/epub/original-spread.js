/** Pair fixed pages only at a genuine opposing-page boundary. Reading order is never reversed in the spine. */
function sidesOf(pub) {
    const recto = pub.pageProgression === 'rtl' ? 'left' : 'right';
    let next = recto;
    return pub.spine.map(item => {
        if (item.layout !== 'fixed' || item.spread === 'none' || !item.linear) { next = recto; return ''; }
        const side = item.pageSpread || next;
        next = side === 'left' ? 'right' : side === 'right' ? 'left' : recto;
        return side;
    });
}
function allows(item, width, height) {
    if (!width || !height || !item || item.layout !== 'fixed' || item.spread === 'none' || !item.linear) return false;
    if (item.spread === 'both' || item.spread === 'portrait') return true; // deprecated portrait is treated as both in EPUB RS 3.3
    if (item.spread === 'landscape') return width > height;
    // At auto, use single pages on phones and narrow desktop side panels.
    return width >= 820 && width > height;
}

export function withOriginalSpread(primary, pub, index, signal, preparePartner) {
    const sides = sidesOf(pub);
    const firstSide = pub.pageProgression === 'rtl' ? 'right' : 'left';
    const candidate = sides[index] === firstSide ? index + 1 : index - 1;
    let container, own, adjacent, observer, secondary, read, task, dead = false;
    const closePair = () => {
        read?.abort(); read = null; task = null;
        secondary?.dispose(); secondary = null;
        adjacent?.remove(); adjacent = null;
        if (own) own.style.width = '100%';
        primary.setSpreadSide('');
    };
    const dispose = () => {
        if (dead) return;
        dead = true; signal?.removeEventListener('abort', dispose);
        observer?.disconnect(); closePair(); primary.dispose(); container?.remove();
        observer = container = own = null;
    };
    signal?.addEventListener('abort', dispose, { once: true });
    const neighbor = delta => {
        if (delta !== 1 && delta !== -1) return -1;
        let i = (secondary ? (delta > 0 ? Math.max(index,candidate) : Math.min(index,candidate)) : index) + delta;
        while (pub.spine[i] && !pub.spine[i].linear) i += delta;
        return pub.spine[i] ? i : -1;
    };
    async function mount(host, options = {}) {
        if (dead || signal?.aborted) throw new DOMException('Chapter closed', 'AbortError');
        if (container) throw new Error('EPUB chapter is already mounted');
        const doc = host.ownerDocument;
        container = doc.createElement('div');
        container.className = 'epub-original-spread';
        container.style.cssText = 'display:flex;direction:ltr;width:100%;height:100%;min-width:0;min-height:0;';
        own = doc.createElement('div');
        own.style.cssText = 'height:100%;min-width:0;width:100%;';
        if (sides[index] === 'right') own.style.order = '2';
        container.append(own); host.append(container);
        async function reconcile() {
            if (dead || !container) return;
            const width = container.clientWidth, height = container.clientHeight, side = sides[index];
            const opposite = sides[candidate];
            const pairable = options.spreads !== false && (side === 'left' || side === 'right') && opposite === (side === 'left' ? 'right' : 'left') &&
                allows(pub.spine[index], width, height) && allows(pub.spine[candidate], width, height);
            if (!pairable) { const had = !!secondary; closePair(); if (had) options.onSpreadChange?.(stage.visibleIndices); return; }
            if (secondary || task) return task;
            const controller = new AbortController(); read = controller;
            task = (async () => {
                let child, slot;
                try {
                    child = await preparePartner(candidate, controller.signal);
                    if (controller.signal.aborted) { child.dispose(); return; }
                    slot = doc.createElement('div');
                    // No reparenting live iframes. Keep the current page undisturbed until its partner loaded.
                    slot.style.cssText = 'position:absolute;visibility:hidden;height:100%;width:50%;min-width:0;';
                    slot.style.order = opposite === 'right' ? '2' : '0';
                    adjacent = slot; container.append(slot);
                    await child.mount(slot, { ...options, onLocation: undefined, onZoom(value) { primary.setZoom(value); options.onZoom?.(value); } });
                    if (controller.signal.aborted || dead) { child.dispose(); slot.remove(); return; }
                    child.frame.dataset.epubSecondary = '';
                    secondary = child;
                    child.setZoom(primary.getZoom());
                    slot.style.position = ''; slot.style.visibility = ''; own.style.width = '50%';
                    primary.setSpreadSide(side); child.setSpreadSide(opposite);
                    options.onSpreadChange?.(stage.visibleIndices);
                } catch (error) {
                    child?.dispose(); slot?.remove();
                    if (!controller.signal.aborted && !dead) options.onSpreadError?.(error);
                    // An unavailable facing page must not suppress a readable primary page.
                } finally { if (read === controller) task = null; }
            })();
            return task;
        }
        try {
            await primary.mount(own, { ...options, onZoom(value) { secondary?.setZoom(value); options.onZoom?.(value); } });
            primary.frame.dataset.epubPrimary = '';
            if (primary.layout === 'fixed') {
                await reconcile();
                if (dead) throw new DOMException('Chapter closed', 'AbortError');
                observer = new doc.defaultView.ResizeObserver(() => { void reconcile(); });
                observer.observe(container);
            }
            return stage;
        } catch (error) { dispose(); throw error; }
    }
    // Preserve descriptor getters (frame/document are null until mount), not a snapshot of their current values.
    const stage = Object.create(primary);
    Object.assign(stage, { dispose, mount, nextIndex: neighbor, setZoom(value) { secondary?.setZoom(value); return primary.setZoom(value); } });
    Object.defineProperty(stage, 'visibleIndices', { get: () => secondary ? [index,candidate].sort((a,b) => a-b) : [index] });
    return stage;
}
