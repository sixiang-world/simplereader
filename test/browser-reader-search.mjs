import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR2sAAAAASUVORK5CYII=', 'base64');
const zip = new JSZip();
zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>');
zip.file('OPS/book.opf', `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>搜尋測試</dc:title><dc:language>zh-TW</dc:language></metadata>
    <manifest>${['a','b','c','d'].map(id => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}
    <item id="art" href="c.png" media-type="image/png"/><item id="other" href="d.png" media-type="image/png"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest>
    <spine>${['a','b','c','d'].map(id => `<itemref idref="${id}"/>`).join('')}</spine></package>`);
zip.file('OPS/nav.xhtml', `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
    ${['a','b','c','d'].map(id => `<li><a href="${id}.xhtml#head">Jump ${id.toUpperCase()}</a></li>`).join('')}</ol></nav></body></html>`);
zip.file('OPS/a.xhtml', '<html><body><h2 id="head">Chapter A heading</h2><p>Looping result alpha</p></body></html>');
zip.file('OPS/b.xhtml', '<html><body><h2 id="head">Chapter B heading</h2><p>axb wildcard counterpart</p></body></html>');
zip.file('OPS/c.xhtml', '<html><body><h2 id="head">Chapter C heading</h2><p><img src="c.png" alt="Particular drawing caption"/></p><p id="needle">Earlier text <em>a.b</em> literal after image</p><p>這裏有閱讀測試和繁體。</p></body></html>');
zip.file('OPS/d.xhtml', '<html><body><h2 id="head">Chapter D heading</h2><p>Looping result delta</p><p><img src="d.png" alt="Other chapter drawing"/></p></body></html>');
zip.file('OPS/c.png', png);
zip.file('OPS/d.png', png);
const epub = await zip.generateAsync({ type: 'nodebuffer' });

async function boot(page, url) {
    page.setDefaultTimeout(12000);
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
    const changelog = page.locator('.changelog-popup');
    if (await changelog.isVisible()) { await page.keyboard.press('Escape'); await changelog.waitFor({ state: 'hidden' }); }
}
async function drop(page, bytes, name, type) {
    return page.evaluate(({ bytes, name, type }) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([Uint8Array.from(bytes)], name, { type }));
        document.getElementById('global-drop-overlay').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    }, { bytes: [...bytes], name, type });
}

await withBrowserTest(async ({ browser, productionURL, baseURL }) => {
    const page = await browser.newPage({ viewport: { width: 990, height: 650 } });
    await page.addInitScript(() => {
        window.archiveTraffic = [];
        window.holdArchivePath = null;
        window.heldRead = null;
        window.lateReplies = [];
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (data, ...rest) {
            if (data?.path || data?.cancelRead !== undefined) window.archiveTraffic.push({ path: data.path, cancel: data.cancelRead, id: data.read });
            if (data?.path && data.path === window.holdArchivePath) {
                const instance = this;
                const receive = event => {
                    if (event.data?.id !== data.id) return;
                    window.lateReplies.push(data.read);
                    instance.removeEventListener('message', receive);
                };
                instance.addEventListener('message', receive);
                window.heldRead = { id: data.read, release: () => send.call(instance, data, ...rest) };
                window.holdArchivePath = null;
                return;
            }
            return send.call(this, data, ...rest);
        };
    });

    page.on('pageerror', error => console.error('Browser error:', error.message));
    const dialog = page.locator('#searchDlg');
    const input = dialog.locator('.search-txt');
    const regex = dialog.locator('.search-regex');
    const status = dialog.getByRole('status');
    const mark = page.locator('#content mark[data-search-highlight]');
    const content = page.locator('#content');
    async function jump(letter) {
        if (!await page.locator('#reader-bookmarks').evaluate(el => el.open)) await page.locator('#reader-navigation').click();
        await page.locator('.epub-chapter-nav').getByRole('button', { name: 'Jump ' + letter }).click();
        await content.getByText('Chapter ' + letter + ' heading').waitFor();
    }
    async function launch() {
        if (!await dialog.isVisible()) await page.keyboard.press('f');
        await input.waitFor();
    }
    async function query(term, forward = true) {
        await launch();
        await input.fill(term);
        await dialog.locator(forward ? '.search-down' : '.search-up').click();
    }
    const progress = () => page.evaluate(() => {
        const key = Object.keys(localStorage).find(k => k.endsWith(':position'));
        return key ? JSON.parse(localStorage.getItem(key) || 'null') : null;
    });
    const readLog = () => page.evaluate(() => window.archiveTraffic);
    async function park(path) {
        await page.evaluate(path => { window.heldRead = null; window.holdArchivePath = path; }, path);
    }
    async function waitPark() {
        await page.waitForFunction(() => window.heldRead !== null);
        return page.evaluate(() => window.heldRead.id);
    }
    async function expectCancelledAndRelease(read) {
        await page.waitForFunction(id => window.archiveTraffic.some(x => x.cancel === id), read).catch(async error => {
            console.error('Expected cancellation of', read, 'traffic:', await readLog());
            throw error;
        });
        await page.evaluate(() => { window.heldRead.release(); window.heldRead = null; });
        await page.waitForFunction(id => window.lateReplies.includes(id), read);
    }
    try {
        await boot(page, productionURL + '/reader/?t2s_enabled=true&t2s_auto_detect=false&epub_chapter_mode=true');
        await drop(page, epub, 'search-fixture.epub', 'application/epub+zip');
        await content.getByText('Chapter A heading').waitFor();
        await query('term not present in this book');
        await status.getByText(/No matches|没有匹配结果/).waitFor();
        assert.equal(await content.getByText('Chapter A heading').isVisible(), true);
        assert.equal(await progress(), null, 'no match must not save progress');
        assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('search-down')), true, 'the search result does not move focus');
        assert.equal((await readLog()).some(x => x.path?.endsWith('.png')), false, 'unmatched scans never read images');
        assert.ok((await readLog()).some(x => x.path === 'OPS/d.xhtml'));

        await query('a.b');
        await mark.getByText('a.b', { exact: true }).waitFor();
        assert.equal(await content.getByText('Chapter C heading').isVisible(), true);
        assert.equal(await mark.locator('..').textContent(), 'a.b');
        assert.equal((await progress()).fragment, 'needle');
        assert.ok((await readLog()).some(x => x.path === 'OPS/c.png'));
        assert.ok(!(await readLog()).some(x => x.path === 'OPS/d.png'), 'only a landed chapter needs its images');
        await query('阅读测试');
        await mark.getByText('阅读测试', { exact: true }).waitFor();
        await query('Particular drawing caption');
        await content.locator('img[data-search-highlight-image][alt="Particular drawing caption"]').waitFor();
        assert.equal(await mark.count(), 0);

        await jump('A');
        await regex.check();
        await query('a.b');
        await mark.getByText('axb', { exact: true }).waitFor();
        assert.equal(await content.getByText('Chapter B heading').isVisible(), true);
        const beforeBad = await progress();
        await query('[');
        await status.getByText(/Invalid regular expression|正则表达式无效/).waitFor();
        assert.deepEqual(await progress(), beforeBad);
        await regex.uncheck();

        await jump('A');
        await query('Looping result');
        await content.getByText('Chapter A heading').waitFor();
        await mark.first().waitFor();
        await dialog.locator('.search-down').click();
        await content.getByText('Chapter D heading').waitFor();
        await dialog.locator('.search-down').click();
        await content.getByText('Chapter A heading').waitFor();
        await dialog.locator('.search-up').click();
        await content.getByText('Chapter D heading').waitFor();

        // Reopen the same book in a fresh page load to avoid reusing any image
        // object URLs. The next read parks a pending matching chapter's image.
        async function reopenAtA() {
            await page.evaluate(() => localStorage.removeItem('STR-Filename'));
            await boot(page, productionURL + '/reader/?t2s_enabled=true&t2s_auto_detect=false&epub_chapter_mode=true');
            await page.locator('.bookshelf [data-filename="search-fixture.epub"] .cover-container').click();
            await content.waitFor();
            await jump('A');
        }
        await reopenAtA();
        const beforeEsc = await progress();
        await park('OPS/c.png');
        await query('a.b');
        const pendingEsc = await waitPark();
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        await expectCancelledAndRelease(pendingEsc);
        assert.deepEqual(await progress(), beforeEsc);
        assert.equal(await content.getByText('Chapter A heading').isVisible(), true);
        assert.equal(await mark.count(), 0);

        await park('OPS/c.png');
        await query('a.b');
        const pendingManual = await waitPark();
        await jump('B');
        await expectCancelledAndRelease(pendingManual);
        await status.getByText(/Search cancelled|已取消搜索/).waitFor();
        assert.equal((await progress()).path, 'OPS/b.xhtml');
        assert.equal(await content.getByText('Chapter C heading').count(), 0);
        assert.equal(await mark.count(), 0);

        await jump('A');
        await park('OPS/b.xhtml');
        await query('axb');
        const pendingEdit = await waitPark();
        await input.fill('Looping result');
        await expectCancelledAndRelease(pendingEdit);
        await dialog.locator('.search-down').click();
        await mark.getByText('Looping result', { exact: true }).waitFor();
        assert.equal(await content.getByText('Chapter A heading').isVisible(), true);

        await park('OPS/c.png');
        await query('a.b');
        const pendingSwitch = await waitPark();
        await drop(page, Buffer.from('Switched to another format.\nSafe new TXT content.'), 'new-text.txt', 'text/plain');
        await content.getByText('Safe new TXT content.').waitFor();
        await dialog.waitFor({ state: 'detached' });
        assert.equal(await content.getByText('Chapter C heading').count(), 0);
        const cancelled = await readLog();
        // Aborting an entire book may terminate its archive instead of sending a cancellation.
        assert.ok(cancelled.some(x => x.id === pendingSwitch));
        console.log('Literal/regex, text and image hit, simplified text, bidirectional wrap, no image reads on misses, and search cancellation passed');
    } finally { await page.close(); }

    const txt = await browser.newPage();
    try {
        await boot(txt, productionURL);
        const paragraphs = Array.from({length: 1200}, (_, i) => i === 1100 ? 'Cross-page needle text.' : `Line ${i} with enough content for test pagination.`);
        await drop(txt, Buffer.from(paragraphs.join('\n')), 'long-search.txt', 'text/plain');
        await txt.locator('#content').getByText('Line 0 with enough content for test pagination.').waitFor();
        assert.equal(await txt.locator('#content').getByText('Cross-page needle text.').count(), 0);
        await txt.keyboard.press('f');
        await txt.locator('#searchDlg input[type=text]').fill('Cross-page needle');
        await txt.locator('#searchDlg .search-down').click();
        await txt.locator('#content mark').getByText('Cross-page needle').waitFor();
        await txt.keyboard.press('Escape');
        assert.equal(await txt.locator('#content mark').count(), 0);
        console.log('Production TXT cross-page result still highlights and clears');
    } finally { await txt.close(); }

    const classic = await browser.newPage();
    try {
        await boot(classic, baseURL);
        await classic.evaluate(async bytes => {
            const { FileHandler } = await import('/client/src/modules/file/file-handler.js');
            await FileHandler.handleEpubFile(new File([Uint8Array.from(bytes)], 'classic-search.epub', { type: 'application/epub+zip' }));
        }, [...epub]);
        await classic.keyboard.press('f');
        await classic.locator('#searchDlg input[type=text]').fill('literal after image');
        await classic.locator('#searchDlg .search-down').click();
        await classic.locator('#content mark').getByText('literal after image').waitFor();
        await classic.locator('#searchDlg .close-btn').click();
        assert.equal(await classic.locator('#searchDlg').count(), 0);
        assert.equal(await classic.locator('#content mark').count(), 0);
        console.log('The compatible whole-book EPUB path retains search and close controls');
    } finally { await classic.close(); }
});
