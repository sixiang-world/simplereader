// Observe the user-visible range in a production page, not injected markup.
export function waitForHit(page, expected) {
    return page.waitForFunction(text => {
        const hit = CSS.highlights.get('easyreader-search-hit');
        return Boolean(hit && (text == null || Array.from(hit, r => r.toString()).join('') === text));
    }, expected ?? null);
}
export function hasTextHit(page) {
    return page.evaluate(() => CSS.highlights.has('easyreader-search-hit'));
}
