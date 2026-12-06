import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

// Real chooser → chapter menu, publication links, footnote dialog and return button.
async function book(vertical) {
    const zip = new JSZip();
    const doc = body => '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Jump fixture</title></head><body>' + body + '</body></html>';
    zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');
    zip.file('book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Jump fixture</dc:title></metadata><manifest>' +
        ['one','two','note','nav'].map(id => '<item id="' + id + '" href="' + id + '.xhtml" media-type="application/xhtml+xml"' + (id === 'nav' ? ' properties="nav"' : '') + '/>').join('') +
        '</manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>');
    zip.file('nav.xhtml', doc('<nav epub:type="toc"><ol><li><a href="one.xhtml">First chapter</a></li><li><a href="two.xhtml">Second chapter</a></li></ol></nav>'));
    const paras = Array.from({ length: 120 }, (_, n) => '<p>Passage ' + n + ' about keeping the exact place where reading was interrupted.</p>').join('');
    zip.file('one.xhtml', doc('<h2>First chapter</h2>' + paras).replace('<body>', vertical ? '<body style="writing-mode:vertical-rl">' : '<body>'));
    zip.file('two.xhtml', doc('<h2>Second chapter</h2><p><a href="#far">See far reference</a> · <a href="note.xhtml#note">Pop-up note</a></p>' +
        paras + '<p id="far">Full reference in the same chapter.</p><p><a href="one.xhtml">Cross-spine source</a></p>'));
    zip.file('note.xhtml', doc('<p id="note">Note outside reading order.</p>'));
    return zip.generateAsync({ type: 'nodebuffer' });
}

await withBrowserTest(async ({ browser, productionURL }) => {
    for (const mode of ['original','vertical','legacy']) {
        const p = await browser.newPage({ viewport: { width: 1100, height: 740 } });
        p.setDefaultTimeout(9000);
        const errors = [];
        p.on('pageerror', err => errors.push(err.message));
        try {
            if (mode === 'legacy') await p.addInitScript(() => localStorage.setItem('epub_chapter_mode','true'));
            await p.goto(productionURL + '/?auto_open_last_book=false');
            await p.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
            if (await p.locator('.changelog-popup').isVisible()) await p.keyboard.press('Escape');
            const back = p.locator('#reader-jump-back');
            const bytes = await book(mode === 'vertical');
            async function choose(name) {
                const chooser = p.waitForEvent('filechooser');
                await p.locator('#open-reader-files').click();
                await (await chooser).setFiles({ name, buffer: bytes, mimeType: 'application/epub+zip' });
                await chapter(0);
            }
            async function chapter(i) {
                await p.locator('#content[data-epub-chapter="' + i + '"]').waitFor();
            }
            async function nav(i) {
                await p.locator('#reader-navigation').click();
                await p.locator('.epub-chapter-nav button[data-epub-chapter="' + i + '"]').click();
                await chapter(i);
            }
            const body = mode === 'legacy' ? p.locator('body') :
                p.frameLocator('#content iframe[data-epub-primary]').locator('body');
            const getOffset = () => body.evaluate(el => {
                const root = el.ownerDocument.querySelector('#content') || el.ownerDocument.scrollingElement;
                return [root.scrollLeft, root.scrollTop];
            });
            await choose('Jump-' + mode + '.epub');
            // A deliberate offset is not a paragraph boundary; a bookmark-only
            // or chapter-only restore will not satisfy these assertions.
            if (mode === 'legacy') {
                await p.locator('#content').getByText('First chapter', { exact: true }).first().waitFor();
                const secondPage = p.locator('#pagination').getByRole('link', { name: '2', exact: true });
                if (await secondPage.isVisible()) await secondPage.click();
            }
            const origin = await body.evaluate((el, vertical) => {
                const root = el.ownerDocument.querySelector('#content') || el.ownerDocument.scrollingElement;
                if (vertical) {
                    root.scrollLeft = -1187;
                    if (!root.scrollLeft) root.scrollLeft = 1187;
                } else root.scrollTop = 1187;
                return [root.scrollLeft, root.scrollTop];
            }, mode === 'vertical');
            assert.ok(origin.some(n => Math.abs(n) > 100), mode + ' fixture did not scroll');
            assert.equal(await back.isVisible(), false, 'plain scrolling has no jump history');
            await nav(1);
            await back.waitFor();
            if (mode !== 'legacy') {
                const local = body.getByRole('link', { name: 'See far reference' });
                const note = body.getByRole('link', { name: 'Pop-up note' });
                const here = await getOffset();
                await note.click();
                await p.locator('dialog.epub-reference-dialog[open]').getByRole('button').click();
                assert.deepEqual(await getOffset(), here);
                await local.click();
                const far = await getOffset();
                assert.ok(far[1] > here[1] + 200, 'fixture internal reference must genuinely jump');
                // A real cross-spine reference stacks a third distinct origin.
                await body.getByRole('link', { name: 'Cross-spine source' }).click();
                await chapter(0);
                await back.click();
                await chapter(1);
                assert.deepEqual(await getOffset(), far, 'cross-spine reference returns to its source');
                await back.click();
                assert.deepEqual(await getOffset(), here, 'in-chapter reference unwinds before the TOC');
            }
            await back.click();
            await chapter(0);
            await back.waitFor({ state: 'hidden' });
            assert.deepEqual(await getOffset(), origin, mode + ' must restore the exact screen');
            // Another jump should not outlive the open book.
            await nav(1);
            await back.waitFor();
            await p.locator('#bookshelf-btn').click();
            await p.locator('#open-reader-files').waitFor();
            assert.equal(await back.isVisible(), false);
            await choose('Another-' + mode + '.epub');
            assert.equal(await back.isVisible(), false, 'new book must not inherit a return target');
            assert.deepEqual(errors, []);
            console.log(mode + ': scoped back stack / exact viewport / no phantom jumps / new book reset');
        } finally { await p.close(); }
    }
});
