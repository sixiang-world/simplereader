import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

// One continuous reader journey, not three isolated method calls. In particular
// the second hit is in the SAME paragraph as the first and the return position
// in chapter one was reached by PageDown, not a named chapter anchor.
async function makeBook() {
    const zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    zip.file('OPS/book.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Reading round trip</dc:title><dc:language>en</dc:language><dc:identifier id="id">round-trip</dc:identifier></metadata><manifest><item id="one" href="start.xhtml" media-type="application/xhtml+xml"/><item id="two" href="find.xhtml" media-type="application/xhtml+xml"/><item id="toc" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>');
    const page = body => '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Round trip</title><style>p{font:18px/42px serif;margin:0} h1{margin:0}</style></head><body>' + body + '</body></html>';
    zip.file('OPS/nav.xhtml', page('<nav epub:type="toc"><ol><li><a href="start.xhtml">Reading</a></li><li><a href="find.xhtml">Looking up a word</a></li></ol></nav>'));
    zip.file('OPS/start.xhtml', page('<h1>Reading</h1>' + Array.from({ length: 135 }, (_, i) => '<p>Reading line ' + i + '</p>').join('')));
    zip.file('OPS/find.xhtml', page('<p>' + Array.from({ length: 140 }, (_, i) => {
        if (i === 43 || i === 101) return '<em id="hit' + i + '">ORBITLOOKUP</em>';
        return 'Unrelated words ' + i;
    }).join('<br/>') + '</p>'));
    return zip.generateAsync({ type: 'nodebuffer' });
}

const frameSelector = '#content iframe[data-epub-original]';
const chapter = i => '#content[data-epub-chapter="' + i + '"] iframe[data-epub-original]';

async function inViewport(page, id) {
    await page.waitForFunction(({ frameSelector, id }) => {
        const doc = document.querySelector(frameSelector)?.contentDocument;
        const el = doc?.getElementById(id);
        if (!el) return false;
        const range = doc.createRange();
        range.selectNodeContents(el);
        const rect = range.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= doc.defaultView.innerHeight && rect.width > 0;
    }, { frameSelector, id });
}

await withBrowserTest(async ({ browser, productionURL }) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(12000);
    try {
        await page.goto(productionURL + '/?auto_open_last_book=false');
        await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
        const announcement = page.locator('.changelog-popup');
        if (await announcement.isVisible()) {
            await page.keyboard.press('Escape');
            await announcement.waitFor({ state: 'hidden' });
        }
        const chooser = page.waitForEvent('filechooser');
        await page.locator('#open-reader-files').click();
        await (await chooser).setFiles({ name: 'round-trip.epub', mimeType: 'application/epub+zip', buffer: await makeBook() });
        await page.frameLocator(chapter(0)).getByRole('heading', { name: 'Reading' }).click();
        const back = page.locator('#reader-jump-back');
        assert.equal(await back.isVisible(), false, 'opening the book does not add a jump');
        await page.keyboard.press('PageDown');
        await page.waitForFunction(s => document.querySelector(s)?.contentDocument?.scrollingElement?.scrollTop > 300, chapter(0));
        assert.equal(await back.isVisible(), false, 'reading forward is not a lookup');
        const position = () => page.locator(frameSelector).evaluate(f => f.contentDocument.scrollingElement.scrollTop);
        // Capture the last settled visual position, not a smooth-scroll intermediate frame.
        await page.locator(frameSelector).evaluate(f => new Promise(resolve => {
            const win = f.contentWindow; let prev = -1, frames = 0;
            function tick() {
                const top = win.scrollY;
                frames = top === prev ? frames + 1 : 0; prev = top;
                if (frames >= 6) resolve(); else win.requestAnimationFrame(tick);
            }
            win.requestAnimationFrame(tick);
        }));
        const readingTop = await position();
        await page.locator('#reader-search-button').click();
        const query = page.locator('#searchDlg .search-txt');
        await query.fill('ORBITLOOKUP');
        await query.press('Enter');
        await inViewport(page, 'hit43');
        const first = await position();
        await query.press('Enter');
        await inViewport(page, 'hit101');
        assert.ok((await position()) - first > 1000, 'next visits the distant second occurrence');
        await query.press('Escape');
        await page.locator('#searchDlg').waitFor({ state: 'hidden' });
        await back.click();
        await inViewport(page, 'hit43');
        await back.click();
        await page.locator(chapter(0)).waitFor();
        await page.waitForFunction(({s, y}) => Math.abs((document.querySelector(s)?.contentWindow?.scrollY ?? -1000) - y) <= 2, { s: chapter(0), y: readingTop });
        assert.equal(await back.isVisible(), false, 'returning to the original line exhausts the jumps');
        console.log('Actual reader controls: page within a chapter → two matches in one long paragraph → back to first hit → same reading viewport (' + readingTop + ' px).');
    } finally { await page.close(); }
});
