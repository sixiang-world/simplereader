import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

// A real opened book: flowing pages in both writing directions plus an authored
// two-page fixed spread and a final short chapter that fits on one screen.
async function book() {
    const zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip');
    zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    const ids = ['flow', 'vertical', 'left', 'right', 'end'];
    const fixed = 'rendition:layout-pre-paginated rendition:spread-both page-spread-';
    zip.file('book.opf', '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid"><metadata><dc:identifier id="uid">screen-test</dc:identifier><dc:title>Screen turn QA</dc:title><dc:language>en</dc:language></metadata><manifest>' +
        ids.map(id => '<item id="' + id + '" href="' + id + '.xhtml" media-type="application/xhtml+xml"/>').join('') +
        '</manifest><spine>' + ids.map(id => '<itemref idref="' + id + '"' +
            (id === 'left' || id === 'right' ? ' properties="' + fixed + id + '"' : '') + '/>').join('') + '</spine></package>');
    for (const id of ids) {
        const flowing = id === 'flow' || id === 'vertical';
        zip.file(id + '.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>' + id + '</title>' +
            (id === 'vertical' ? '<style>html{writing-mode:vertical-rl}</style>' : '') +
            (['left', 'right'].includes(id) ? '<meta name="viewport" content="width=400,height=600"/>' : '') +
            '</head><body><h1>Chapter ' + id + '</h1>' +
            (id === 'flow' ? '<div id="nested" style="height:60px;overflow:auto">' + '<p>Nested lines</p>'.repeat(25) + '</div>' : '') +
            (flowing ? '<p>Ordinary chapter paragraph.</p>'.repeat(150) : '') + '</body></html>');
    }
    return zip.generateAsync({ type: 'nodebuffer' });
}

const frame = '#content iframe[data-epub-primary]';
async function metrics(page) {
    return page.locator(frame).evaluate(el => {
        const doc = el.contentDocument, root = doc.scrollingElement;
        const x = doc.defaultView.getComputedStyle(root).writingMode === 'vertical-rl';
        return { offset: Math.abs(x ? root.scrollLeft : root.scrollTop), page: x ? root.clientWidth : root.clientHeight,
            max: x ? root.scrollWidth - root.clientWidth : root.scrollHeight - root.clientHeight };
    });
}
async function state(page, index) {
    await page.waitForFunction(index => document.querySelector('#content')?.dataset.epubChapter === String(index), index);
    await page.locator(frame).waitFor();
}
async function focusFrame(page) {
    // Focus without click-to-scroll or letting the test scroll an element into view.
    await page.locator(frame).evaluate(el => el.contentWindow.focus());
}
await withBrowserTest(async ({ browser, productionURL }) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        await page.goto(productionURL + '/?auto_open_last_book=false');
        await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
        if (await page.locator('.changelog-popup').isVisible()) await page.keyboard.press('Escape');
        const chooser = page.waitForEvent('filechooser');
        await page.locator('#open-reader-files').click();
        await (await chooser).setFiles({ name: 'screen-turn.epub', mimeType: 'application/epub+zip', buffer: await book() });
        await state(page, 0);
        const original = await metrics(page);
        assert.ok(original.max > 3 * original.page);
        await focusFrame(page);
        // Both shell and iframe focus follow the same path. Repeated discrete taps
        // must not be dropped by the original chapter-jump keyboard throttle.
        await page.keyboard.press('PageDown');
        await state(page, 0);
        const first = await metrics(page);
        assert.ok(first.offset > original.page * .85 && first.offset < original.page, JSON.stringify(first));
        await page.keyboard.press('PageDown');
        const second = await metrics(page);
        assert.ok(second.offset > first.offset + original.page * .85);
        await page.keyboard.press('PageUp');
        assert.ok(Math.abs((await metrics(page)).offset - first.offset) < 2);
        await page.keyboard.press('PageUp');
        await page.keyboard.press('PageUp');
        await state(page, 0);
        assert.ok((await metrics(page)).offset < 2, 'at start of first chapter');

        // Neither a host search field nor an IME composition may page the book.
        await focusFrame(page);
        await page.keyboard.press('f');
        await page.locator('#searchDlg .search-txt').fill('reading');
        await page.keyboard.press('PageDown');
        assert.equal(await page.locator('#searchDlg .search-txt').inputValue(), 'reading');
        assert.ok((await metrics(page)).offset < 2);
        await page.keyboard.press('Escape');
        await page.locator('#searchDlg').waitFor({ state: 'detached' });
        const ignoredComposition = await page.locator(frame).evaluate(el => {
            const w = el.contentWindow;
            return w.document.body.dispatchEvent(new w.KeyboardEvent('keydown', {
                key: 'PageDown', isComposing: true, cancelable: true, bubbles: true
            }));
        });
        assert.ok(ignoredComposition && (await metrics(page)).offset < 2);

        // A focused independently scrolling element owns its PageDown.
        await page.frameLocator(frame).locator('#nested').evaluate(el => { el.tabIndex = 0; el.focus(); });
        await page.keyboard.press('PageDown');
        await page.waitForFunction(selector => document.querySelector(selector)?.contentDocument.getElementById('nested').scrollTop > 5, frame);
        assert.ok((await metrics(page)).offset < 2);
        await page.frameLocator(frame).locator('#nested').evaluate(el => el.blur());
        await focusFrame(page);
        for (let i = 0; i < 20 && (await metrics(page)).offset < original.max - 1; i++)
            await page.keyboard.press('PageDown');
        assert.ok(Math.abs((await metrics(page)).offset - original.max) < 2, 'land on chapter end before changing');
        await state(page, 0);
        await page.keyboard.press('PageDown');
        await state(page, 1);
        const v = await metrics(page);
        assert.ok(v.max > 2 * v.page && v.offset < 2);
        // After the new frame mounts focus stays in the host. PageUp must return to the *end*.
        await page.keyboard.press('PageUp');
        await state(page, 0);
        assert.ok(Math.abs((await metrics(page)).offset - original.max) < 2);
        await page.keyboard.press('PageDown');
        await state(page, 1);
        await focusFrame(page);
        await page.keyboard.press('PageDown');
        const vx = await metrics(page);
        assert.ok(vx.offset > v.page * .85 && vx.offset < v.page);
        await page.keyboard.press('PageUp');
        assert.ok((await metrics(page)).offset < 2);
        // ArrowRight stays an explicit chapter jump even from the beginning.
        await page.keyboard.press('ArrowRight');
        await state(page, 2);
        await page.locator('#content iframe[data-epub-secondary]').waitFor();
        await focusFrame(page);
        await page.keyboard.press('PageDown');
        await state(page, 4); // page 3 was already displayed as the facing page
        await page.keyboard.press('PageDown');
        await state(page, 4);
        await page.keyboard.press('PageUp');
        await state(page, 3); // right page is primary and left is its facing page
        await page.locator('#content iframe[data-epub-secondary]').waitFor();
        await page.keyboard.press('PageUp');
        await state(page, 1);
        assert.ok(Math.abs((await metrics(page)).offset - v.max) < 2, 'return to final vertical column');
        console.log('Screen turns: horizontal/vertical, boundary return, fixed spread, shell/frame focus, nested scrolling and arrows OK.');
    } finally { await page.close(); }
});
