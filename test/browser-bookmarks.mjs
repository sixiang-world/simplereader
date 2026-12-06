import { waitForHit } from './helpers/search-hit.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

const name = 'same-name.txt';
const target = label => `Bookmark target in volume ${label}`;
function text(label) {
    return Array.from({ length: 10 }, (_, chapter) => [
        `第${chapter + 1}章 验证章节 ${chapter + 1}`, '',
        ...Array.from({ length: 39 }, (_, line) => chapter === 5 && line === 13 ? target(label) :
            `第${chapter + 1}章正文第${line}段，这里用来验证分页与书签位置，仅为合成文本。`),
    ]).flat().join('\n');
}
const zip = new JSZip();
zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>');
zip.file('OPS/book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Repeat EPUB</dc:title></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="a"/><itemref idref="b"/><itemref idref="a"/></spine></package>');
zip.file('OPS/nav.xhtml', '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="a.xhtml#a">First authored A</a></li><li><a href="b.xhtml#b">Authored B</a></li><li><a href="a.xhtml#a">Second authored A</a></li></ol></nav></body></html>');
zip.file('OPS/a.xhtml', '<html><body><h2 id="a">Repeated EPUB passage</h2><p>Content shared by both occurrences.</p></body></html>');
zip.file('OPS/b.xhtml', '<html><body><h2 id="b">Middle EPUB chapter</h2><p>Independent middle passage.</p></body></html>');
const epub = await zip.generateAsync({ type: 'nodebuffer' });

async function boot(page, base) {
    page.setDefaultTimeout(12000);
    await page.goto(base);
    await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
    const changelog = page.locator('.changelog-popup');
    if (await changelog.isVisible()) { await page.keyboard.press('Escape'); await changelog.waitFor({ state: 'hidden' }); }
}
async function drop(page, bytes, filename, mimeType) {
    await page.evaluate(({ bytes, filename, mimeType }) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([Uint8Array.from(bytes)], filename, { type: mimeType }));
        document.getElementById('global-drop-overlay').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    }, { bytes: [...bytes], filename, mimeType });
}
async function rows(page) {
    return page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open('SimpleTextReader');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        async function get(store) {
            return new Promise((resolve, reject) => {
                const request = db.transaction(store).objectStore(store).getAll();
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
        }
        try {
            const [originals, processed] = await Promise.all([get('bookfiles'), get('bookProcessed')]);
            const caches = new Map(processed.map(record => [record.name, record]));
            return Promise.all(originals.map(async row => ({
                id: row.name, name: row.displayName, format: Boolean(row.is_epub),
                text: !row.is_epub ? await row.data.text() : "",
                mode: row.pageBreakOnTitle, breaks: caches.get(row.name)?.page_breaks,
            })));
        } finally { db.close(); }
    });
}
async function waitRow(page, predicate) {
    for (let i = 0; i < 100; i++) {
        const found = (await rows(page)).find(predicate);
        if (found) return found;
        await page.waitForTimeout(65);
    }
    throw Error('expected original and processed book on shelf');
}
function readField(page, book, field) {
    return page.evaluate(({ book, field }) => localStorage.getItem('simplereader:book:' + encodeURIComponent(book) + ':' + field), { book, field });
}
function writeField(page, book, field, value) {
    return page.evaluate(({ book, field, value }) => localStorage.setItem('simplereader:book:' + encodeURIComponent(book) + ':' + field, value), { book, field, value });
}
function panel(page) { return page.locator('#reader-bookmarks'); }
async function openPanel(page, byKeyboard = false) {
    if (!await panel(page).evaluate(el => el.open)) {
        const summary = panel(page).locator('summary');
        if (byKeyboard) { await summary.focus(); await page.keyboard.press('Enter'); }
        else await summary.click();
    }
    await panel(page).locator('button').first().waitFor();
}
async function add(page, byKeyboard = false) {
    await openPanel(page, byKeyboard);
    const button = panel(page).getByRole('button', { name: /Bookmark this position|添加当前位置/ });
    if (byKeyboard) { await button.focus(); await page.keyboard.press('Space'); }
    else await button.click();
}
async function closeReader(page) {
    const p = panel(page);
    if (await p.evaluate(el => el.open)) {
        await p.locator('summary').focus();
        await page.keyboard.press('Escape');
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#reader-bookmarks').hidden && !document.querySelector('#reader-bookmarks').children.length);
}
async function openBook(page, id) {
    await page.locator(`.bookshelf [data-book-id="${id}"] .cover-container`).click();
    await panel(page).waitFor();
}
async function findText(page, word) {
    await page.keyboard.press('f');
    const dialog = page.locator('#searchDlg');
    await dialog.locator('input[type=text]').fill(word);
    await dialog.locator('.search-down').click();
    await waitForHit(page, word);
    await page.keyboard.press('Escape');
}
async function atPassage(page, target) {
    await page.waitForFunction(term => [...document.querySelectorAll('#content [data-line-num]')].some(line => {
        const top = line.getBoundingClientRect().top;
        return line.textContent.includes(term) && top >= -10 && top < 180;
    }), target);
}
async function restore(page, bytes, pattern) {
    const controls = page.locator('#library-backup-controls');
    await page.locator('#setting-btn').click();
    await page.locator('#setting-tab-general').click();
    const chooser = page.waitForEvent('filechooser');
    await controls.locator('button').nth(1).click();
    await (await chooser).setFiles({ name: 'bookmarks.zip', mimeType: 'application/zip', buffer: bytes });
    const dialog = page.locator('.library-backup-dialog');
    await dialog.getByRole('status').getByText(pattern).waitFor();
    await dialog.locator('button').first().click();
    await page.locator('#settings-close').click();
}

await withBrowserTest(async ({ browser, productionURL, baseURL }) => {
    const page = await browser.newPage({ viewport: { width: 940, height: 650 } });
    await page.addInitScript(() => {
        window.bookmarkHold = false;
        window.bookmarkReadHeld = false;
        window.readerArchivesStopped = 0;
        const send = Worker.prototype.postMessage;
        const stop = Worker.prototype.terminate;
        Worker.prototype.postMessage = function (message, ...rest) {
            if (window.bookmarkHold && message?.path === 'OPS/b.xhtml') {
                window.bookmarkReadHeld = true;
                return;
            }
            return send.call(this, message, ...rest);
        };
        Worker.prototype.terminate = function () { window.readerArchivesStopped++; return stop.call(this); };
    });
    const base = productionURL + '/reader/?ui_language=en&epub_chapter_mode=true';
    let first, second, epubBook, bytes;
    try {
        await boot(page, base);
        await drop(page, Buffer.from(text('A')), name, 'text/plain');
        await panel(page).waitFor();
        await findText(page, target('A'));
        first = await waitRow(page, row => row.name === name && row.text.includes(target('A')) && row.breaks?.length > 1);
        await add(page, true);
        await panel(page).getByRole('status').getByText('Bookmark added').waitFor();
        const firstSaved = JSON.parse(await readField(page, first.id, 'bookmarks'));
        assert.equal(firstSaved[0].title, target('A'));
        assert.equal(firstSaved[0].position.kind, 'txt');
        const reordered = { ...firstSaved[0], position: Object.fromEntries(Object.entries(firstSaved[0].position).reverse()) };
        await writeField(page, first.id, 'bookmarks', JSON.stringify([reordered]));
        await add(page);
        await panel(page).getByRole('status').getByText('This passage is already bookmarked').waitFor();
        assert.equal(JSON.parse(await readField(page, first.id, 'bookmarks')).length, 1);
        await page.locator('html').evaluate(el => el.setAttribute('data-lang', 'zh'));
        await panel(page).locator('summary').getByText('书签').waitFor();
        await panel(page).getByRole('button', { name: '删除 ' + target('A'), exact: true }).waitFor();
        await page.locator('html').evaluate(el => el.setAttribute('data-lang', 'en'));
        await panel(page).locator('summary').getByText('Bookmarks').waitFor();

        await drop(page, Buffer.from(text('B')), name, 'text/plain');
        await panel(page).waitFor();
        await findText(page, target('B'));
        second = await waitRow(page, row => row.name === name && row.text.includes(target('B')) && row.breaks?.length > 1);
        assert.notEqual(first.id, second.id);
        await add(page);
        await panel(page).getByRole('button', { name: target('B'), exact: true }).waitFor();
        assert.equal(await panel(page).getByRole('button', { name: target('A'), exact: true }).count(), 0);
        assert.equal(JSON.parse(await readField(page, first.id, 'bookmarks'))[0].title, target('A'));

        await closeReader(page);
        await page.evaluate(() => localStorage.removeItem('STR-Filename'));
        await boot(page, base + '&no-pagebreak-on-title&p_fontSize=2em');
        await openBook(page, first.id);
        const repaged = await waitRow(page, row => row.id === first.id && row.mode === false);
        assert.notDeepEqual(repaged.breaks, first.breaks);
        await openPanel(page, true);
        const jump = panel(page).getByRole('button', { name: target('A'), exact: true });
        await jump.focus();
        await page.keyboard.press('Enter');
        await atPassage(page, target('A'));
        assert.equal(JSON.parse(await readField(page, first.id, 'position')).line, firstSaved[0].position.line);
        assert.equal(await panel(page).evaluate(el => el.open), false);
        const bad = { id: 'bad-test', title: 'Invalid source location', position: { version: 1, kind: 'txt', line: 99999, signature: 'deadbeef' } };
        await writeField(page, first.id, 'bookmarks', JSON.stringify([reordered, bad]));
        await openPanel(page);
        const before = await readField(page, first.id, 'position');
        await panel(page).getByRole('button', { name: 'Invalid source location', exact: true }).click();
        await panel(page).getByRole('status').getByText('Bookmark position unavailable, no jump').waitFor();
        assert.equal(await readField(page, first.id, 'position'), before);
        await panel(page).getByRole('button', { name: 'Remove Invalid source location', exact: true }).click();
        await panel(page).getByRole('status').getByText('Bookmark removed').waitFor();

        await drop(page, epub, 'repeated.epub', 'application/epub+zip');
        await page.locator('#content').getByText('Repeated EPUB passage').waitFor();
        epubBook = await waitRow(page, row => row.name === 'repeated.epub' && row.format);
        const chapter = index => page.locator(`.epub-chapter-nav [data-epub-chapter="${index}"]`);
        await add(page);
        await panel(page).getByRole('status').getByText('Bookmark added').waitFor();
        await chapter(1).click();
        await page.locator('#content').getByText('Middle EPUB chapter').waitFor();
        await add(page);
        await panel(page).getByRole('button', { name: 'Middle EPUB chapter', exact: true }).waitFor();
        await chapter(2).click();
        await page.locator('#content').getByText('Repeated EPUB passage').waitFor();
        await add(page);
        // The click requests a cross-tab-serialized commit. The old/new
        // repeated-position controls are not both visible until it has saved.
        const repeats = panel(page).getByRole('button', { name: 'Repeated EPUB passage', exact: true });
        await repeats.nth(1).waitFor();
        const bookmarks = JSON.parse(await readField(page, epubBook.id, 'bookmarks'));
        assert.deepEqual(bookmarks.map(x => [x.position.path, x.position.occurrence]),
            [['OPS/a.xhtml', 0], ['OPS/b.xhtml', 0], ['OPS/a.xhtml', 1]]);
        await repeats.first().click();
        await page.waitForFunction(() => document.querySelector('#content')?.getAttribute('data-epub-chapter') === '0');
        await openPanel(page);
        await repeats.last().click();
        await page.waitForFunction(() => document.querySelector('#content')?.getAttribute('data-epub-chapter') === '2');
        const savedEpub = await readField(page, epubBook.id, 'position');
        assert.equal(JSON.parse(savedEpub).occurrence, 1);
        const wrong = { ...bookmarks[0], id: 'absent-occurrence', title: 'Missing EPUB occurrence', position: { ...bookmarks[0].position, occurrence: 99 } };
        await writeField(page, epubBook.id, 'bookmarks', JSON.stringify([...bookmarks, wrong]));
        await openPanel(page);
        await panel(page).getByRole('button', { name: 'Missing EPUB occurrence', exact: true }).click();
        await panel(page).getByRole('status').getByText('Bookmark position unavailable, no jump').waitFor();
        assert.equal(await readField(page, epubBook.id, 'position'), savedEpub);
        await panel(page).getByRole('button', { name: 'Remove Missing EPUB occurrence' }).click();
        await panel(page).getByRole('button', { name: 'Missing EPUB occurrence', exact: true }).waitFor({ state: 'detached' });
        const wrongBlock = { ...bookmarks[1], id: 'absent-block', title: 'Missing EPUB paragraph', position: {
            ...bookmarks[1].position, block: 7500, signature: 'deadf00d', fragment: undefined,
        } };
        await writeField(page, epubBook.id, 'bookmarks', JSON.stringify([...bookmarks, wrongBlock]));
        await panel(page).locator('summary').click();
        await openPanel(page);
        await panel(page).getByRole('button', { name: 'Missing EPUB paragraph', exact: true }).click();
        await panel(page).getByRole('status').getByText('Bookmark position unavailable, no jump').waitFor();
        assert.equal(await readField(page, epubBook.id, 'position'), savedEpub);
        assert.equal(await page.locator('#content').getByText('Repeated EPUB passage').isVisible(), true);
        await panel(page).getByRole('button', { name: 'Remove Missing EPUB paragraph' }).click();
        await panel(page).getByRole('button', { name: 'Missing EPUB paragraph', exact: true }).waitFor({ state: 'detached' });

        await openPanel(page);
        const previousStops = await page.evaluate(() => window.readerArchivesStopped);
        await page.evaluate(() => { window.bookmarkHold = true; });
        await panel(page).getByRole('button', { name: 'Middle EPUB chapter', exact: true }).click();
        await page.waitForFunction(() => window.bookmarkReadHeld);
        // Interrupt the bookmark via the real return-to-shelf shortcut (outside the panel).
        await page.locator('#content').dispatchEvent('click');
        await page.locator('#content').evaluate(el => { el.tabIndex = -1; el.focus(); });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.getElementById('reader-bookmarks').hidden && !document.getElementById('reader-bookmarks').children.length);
        assert.ok((await page.evaluate(() => window.readerArchivesStopped)) > previousStops);
        assert.equal(await readField(page, epubBook.id, 'position'), savedEpub);
        await openBook(page, epubBook.id);
        await page.waitForFunction(() => document.querySelector('#content')?.getAttribute('data-epub-chapter') === '2');
        await closeReader(page);
        await openBook(page, first.id);
        await openPanel(page);
        assert.equal(await panel(page).getByRole('button', { name: 'Middle EPUB chapter', exact: true }).count(), 0);
        await closeReader(page);

        const started = page.waitForEvent('download');
        await page.locator('#setting-btn').click();
        await page.locator('#setting-tab-general').click();
        await page.locator('#library-backup-controls button').first().click();
        await page.locator('.library-backup-dialog a[download]').click();
        bytes = await readFile(await (await started).path());
        assert.ok(bytes.length > 0);
        console.log('TXT same-name, real repagination, keyboard and language; EPUB repeated-spine bookmarks and cancelled jump passed');
    } finally { await page.close(); }

    const targetPage = await browser.newPage({ viewport: { width: 940, height: 650 } });
    try {
        await boot(targetPage, base);
        await restore(targetPage, bytes, /Added 3.*Skipped 0/);
        await openBook(targetPage, first.id);
        await findText(targetPage, '第1章正文第5段');
        await openPanel(targetPage);
        await panel(targetPage).getByRole('button', { name: target('A'), exact: true }).click();
        await atPassage(targetPage, target('A'));
        await closeReader(targetPage);
        await openBook(targetPage, epubBook.id);
        async function restoredJump(last, index) {
            await openPanel(targetPage);
            const duplicate = panel(targetPage).getByRole('button', { name: 'Repeated EPUB passage', exact: true });
            await (last ? duplicate.last() : duplicate.first()).click();
            await targetPage.waitForFunction(index => !document.getElementById('reader-bookmarks').open &&
                document.querySelector('#content')?.getAttribute('data-epub-chapter') === String(index), index);
        }
        await restoredJump(false, 0);
        await restoredJump(true, 2);
        await openPanel(targetPage);
        await panel(targetPage).getByRole('button', { name: 'Remove Middle EPUB chapter', exact: true }).click();
        await panel(targetPage).getByRole('button', { name: 'Middle EPUB chapter', exact: true }).waitFor({ state: 'detached' });
        const current = await readField(targetPage, epubBook.id, 'bookmarks');
        await closeReader(targetPage);
        await writeField(targetPage, first.id, 'bookmarks', '');
        await restore(targetPage, bytes, /Added 0.*Skipped 3/);
        assert.equal(await readField(targetPage, first.id, 'bookmarks'), '');
        assert.equal(await readField(targetPage, epubBook.id, 'bookmarks'), current);
        await openBook(targetPage, epubBook.id);
        await openPanel(targetPage);
        assert.equal(await panel(targetPage).getByRole('button', { name: 'Middle EPUB chapter', exact: true }).count(), 0);
        console.log('Real ZIP restored jumpable TXT/EPUB bookmarks; repeated restore kept local edits and cleared data');
    } finally { await targetPage.close(); }

    const anonymous = await browser.newPage();
    try {
        await boot(anonymous, baseURL + '/?ui_language=en');
        await drop(anonymous, Buffer.from(text('C')), 'private-book.txt', 'text/plain');
        await panel(anonymous).waitFor();
        await anonymous.evaluate(async () => {
            const { settings } = await import('/client/src/modules/settings/settings.js');
            settings.values.anonymous_mode = true;
            settings.applySettings();
        });
        await anonymous.waitForFunction(() => document.getElementById('reader-bookmarks').hidden && !document.getElementById('reader-bookmarks').children.length);
        console.log('Switching an already-open book to anonymous mode removes the panel and old nodes');
    } finally { await anonymous.close(); }
});
