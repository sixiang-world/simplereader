import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

const file = 'epub-mode-fixture.epub';
const repeated = 'Repeated ordinary EPUB heading';
const middle = 'Middle chapter reading target';
const note = 'A note stored outside the reading order';
const zip = new JSZip();
zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>');
zip.file('OPS/book.opf', `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Open mode fixture</dc:title><dc:language>en</dc:language></metadata><manifest>
    <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
    <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
    <item id="n" href="notes.xhtml" media-type="application/xhtml+xml"/>
    <item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
    </manifest><spine><itemref idref="a"/><itemref idref="b"/><itemref idref="a"/></spine></package>`);
zip.file('OPS/nav.xhtml', '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="a.xhtml#top">Repeated chapter</a></li><li><a href="b.xhtml#marker">Middle chapter</a></li></ol></nav></body></html>');
const tail = title => Array.from({ length: 38 }, (_, i) => `<p>${title} filler paragraph ${i} for realistic pagination. This is an ordinary synthetic sample without external assets.</p>`).join('');
zip.file('OPS/a.xhtml', `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><h2 id="top">${repeated}</h2>
    <p><a epub:type="noteref" href="notes.xhtml#outside">Open reference</a></p><p><a href="b.xhtml#marker">Open middle chapter</a></p>${tail('Repeated')}</body></html>`);
zip.file('OPS/b.xhtml', `<html><body><h2>Middle heading</h2><p id="marker">${middle}</p>${tail('Middle')}</body></html>`);
zip.file('OPS/notes.xhtml', `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><aside epub:type="footnote" id="outside"><p>${note}</p></aside></body></html>`);
const bytes = await zip.generateAsync({ type: 'nodebuffer' });

async function boot(page, url) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
    const changelog = page.locator('.changelog-popup');
    if (await changelog.isVisible()) {
        await page.keyboard.press('Escape');
        await changelog.waitFor({ state: 'hidden' });
    }
}

async function choose(page, name, mimeType, buffer) {
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#open-reader-files').click();
    await (await chooser).setFiles({ name, mimeType, buffer });
}

async function options(page, enabled, prior) {
    const gear = page.locator('#setting-btn');
    await gear.click();
    await page.locator('#setting-tab-reader').click();
    const item = page.locator('#setting_epub_chapter_mode');
    const labels = page.locator('#settingLabel-setting_epub_chapter_mode');
    assert.match(await labels.evaluate(el => getComputedStyle(el, '::before').content), /Open EPUB chapter by chapter/);
    assert.match(await item.ariaSnapshot(), /Open EPUB chapter by chapter/);
    assert.equal(await item.isChecked(), prior);
    const tooltip = page.locator('#tooltip-setting_epub_chapter_mode');
    await tooltip.waitFor({ state: 'attached' });
    assert.match(await tooltip.evaluate(el => getComputedStyle(el, '::before').content), /next time you open an EPUB/);
    if (enabled !== prior) {
        await item.locator('..').locator('.switch__gfx').click();
        assert.equal(await item.isChecked(), enabled);
        assert.equal(await page.evaluate(() => localStorage.getItem('epub_chapter_mode')), String(enabled));
    }
    await page.keyboard.press('Escape');
    await page.locator('#settings-overlay').waitFor({ state: 'hidden' });
}

function field(page, id, name) {
    return page.evaluate(({ id, name }) => localStorage.getItem('simplereader:book:' + encodeURIComponent(id) + ':' + name), { id, name });
}

async function waitPosition(page, id, path, occurrence) {
    await page.waitForFunction(({ id, path, occurrence }) => {
        const position = JSON.parse(localStorage.getItem('simplereader:book:' + encodeURIComponent(id) + ':position') || 'null');
        return position?.path === path && position.occurrence === occurrence;
    }, { id, path, occurrence });
}

async function shelf(page) {
    const panel = page.locator('#reader-bookmarks');
    if (await panel.evaluate(el => el.open)) {
        await panel.locator('summary').focus();
        await page.keyboard.press('Escape');
    }
    await page.keyboard.press('Escape');
    await page.locator('#dropzone-text').waitFor({ state: 'visible' });
}

async function open(page, id) {
    await page.locator(`.bookshelf [data-book-id="${id}"] .cover-container`).click();
}

function text(page, word) {
    return page.locator('#content').getByText(word, { exact: true }).first();
}

async function atPassage(page, word) {
    await page.waitForFunction(value => [...document.querySelectorAll('#content [data-line-num]')].some(line => {
        const top = line.getBoundingClientRect().top;
        return line.textContent.includes(value) && top >= -12 && top < 220;
    }), word);
}

async function chapterNavigation(page) {
    const panel = page.locator('#reader-bookmarks');
    await panel.locator('summary').waitFor({ state: 'visible' });
    const mergedNavigation = panel.locator('#reader-navigation-panel');
    if (await mergedNavigation.count() && !(await panel.evaluate(el => el.open))) {
        await panel.locator('summary').click();
    }
    const navigation = page.locator('.epub-chapter-nav');
    await navigation.waitFor({ state: 'visible' });
    return navigation;
}

async function assertCurrentChapter(page, index) {
    const nav = await chapterNavigation(page);
    assert.equal(await nav.locator('[aria-current=location]').getAttribute('data-epub-chapter'), String(index));
    const panel = page.locator('#reader-bookmarks');
    if (await panel.locator('#reader-navigation-panel').count()) {
        assert.equal(await page.locator('#content').getAttribute('data-epub-chapter'), String(index));
        await panel.locator('summary').click();
    }
}

async function addBookmark(page) {
    const panel = page.locator('#reader-bookmarks');
    if (!(await panel.evaluate(el => el.open))) await panel.locator('summary').click();
    await panel.getByRole('button', { name: 'Bookmark this position' }).click();
    await panel.getByRole('status').getByText('Bookmark added').waitFor();
    await panel.locator('summary').click();
}

async function jumpBookmark(page, index) {
    const panel = page.locator('#reader-bookmarks');
    if (!(await panel.evaluate(el => el.open))) await panel.locator('summary').click();
    await panel.locator('li').nth(index).locator('button').first().click();
    await page.waitForFunction(() => !document.getElementById('reader-bookmarks').open);
}

function workerReads(page) {
    return page.evaluate(() => window.epubModeReads.splice(0));
}

async function shelfRows(page) {
    return page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const open = indexedDB.open('SimpleTextReader');
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
        });
        const read = store => new Promise((resolve, reject) => {
            const get = db.transaction(store).objectStore(store).getAll();
            get.onsuccess = () => resolve(get.result);
            get.onerror = () => reject(get.error);
        });
        try {
            const [books, processed] = await Promise.all([read('bookfiles'), read('bookProcessed')]);
            const originals = await Promise.all(books.map(async row => {
                const digest = await crypto.subtle.digest('SHA-256', await row.data.arrayBuffer());
                const sha = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
                return { id: row.name, name: row.displayName, sha };
            }));
            return { originals, processed: processed.map(row => ({ id: row.name, fields: Object.keys(row).sort() })) };
        } finally { db.close(); }
    });
}

await withBrowserTest(async ({ browser, productionURL }) => {
    const page = await browser.newPage({ viewport: { width: 960, height: 650 } });
    page.setDefaultTimeout(16000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
        window.epubModeReads = [];
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (request, ...rest) {
            if (typeof request?.path === 'string') window.epubModeReads.push(request.path);
            return post.call(this, request, ...rest);
        };
    });
    const url = productionURL + '/reader/?ui_language=en&auto_open_last_book=false&epub_original_layout=false';
    try {
        await boot(page, url);
        await options(page, false, false);
        assert.notEqual(await page.evaluate(() => localStorage.getItem('epub_chapter_mode')), 'true');
        await choose(page, file, 'application/epub+zip', bytes);
        await text(page, repeated).waitFor();
        assert.deepEqual((await workerReads(page)).filter(path => path.endsWith('.xhtml')), []);
        assert.equal(await page.locator('.epub-chapter-nav').count(), 0);
        await page.getByRole('link', { name: 'Open reference' }).click();
        await page.locator('#footnotediv').getByText(note).waitFor();
        await page.getByRole('link', { name: 'Open middle chapter' }).click();
        await atPassage(page, middle);
        const id = await page.evaluate(() => localStorage.getItem('STR-Filename'));
        assert.ok(id?.startsWith('book:'));
        await waitPosition(page, id, 'OPS/b.xhtml', 0);
        const originalWholeLine = Number(await field(page, id, 'line'));
        assert.ok(originalWholeLine > 0);
        await addBookmark(page);
        const fromWhole = JSON.parse(await field(page, id, 'bookmarks'));
        assert.equal(fromWhole[0].position.path, 'OPS/b.xhtml');
        console.log('Comfort layout defaults to actual whole-book loading; whole-mode links, non-spine footnote, progress and bookmark work');

        await options(page, true, false);
        assert.equal(await page.locator('.epub-chapter-nav').count(), 0, 'setting must not remount an open book');
        await atPassage(page, middle);
        await shelf(page);
        await boot(page, url);
        await options(page, true, true);
        await open(page, id);
        await atPassage(page, middle);
        const resumedReads = await workerReads(page);
        assert.ok(resumedReads.includes('OPS/b.xhtml') && !resumedReads.includes('OPS/a.xhtml'), 'from a whole-book anchor only the current chapter loads');
        await (await chapterNavigation(page)).locator('[data-epub-chapter="2"]').click();
        await text(page, repeated).waitFor();
        await waitPosition(page, id, 'OPS/a.xhtml', 1);
        assert.equal(Number(await field(page, id, 'line')), originalWholeLine, 'chapter mode must not overwrite the old flat line');
        await addBookmark(page);
        const fromBoth = JSON.parse(await field(page, id, 'bookmarks'));
        assert.equal(fromBoth[1].position.occurrence, 1);

        await options(page, false, true);
        await assertCurrentChapter(page, 2);
        await shelf(page);
        await boot(page, url);
        await options(page, false, false);
        await open(page, id);
        await atPassage(page, repeated);
        const restoredFlat = Number(await text(page, repeated).evaluate(el => el.closest('[data-line-num]').dataset.lineNum));
        assert.ok(restoredFlat > originalWholeLine, 'whole reopening must land on the second occurrence, not the first');
        assert.equal(await page.locator('.epub-chapter-nav').count(), 0);
        assert.equal(Number(await field(page, id, 'line')), originalWholeLine, 'read-back should not rewrite either progress record');
        await jumpBookmark(page, 0);
        await atPassage(page, middle);
        await waitPosition(page, id, 'OPS/b.xhtml', 0);
        await jumpBookmark(page, 1);
        await atPassage(page, repeated);
        assert.equal(Number(await field(page, id, 'line')), restoredFlat);
        await waitPosition(page, id, 'OPS/a.xhtml', 1);

        await options(page, true, false);
        await shelf(page);
        assert.deepEqual(await shelfRows(page), { originals: [{ id, name: file, sha: createHash('sha256').update(bytes).digest('hex') }], processed: [{ id, fields: ['encoding', 'name'] }] });
        await open(page, id);
        await atPassage(page, repeated);
        await assertCurrentChapter(page, 2);
        await jumpBookmark(page, 0);
        await atPassage(page, middle);
        await waitPosition(page, id, 'OPS/b.xhtml', 0);
        assert.deepEqual(JSON.parse(await field(page, id, 'bookmarks')), fromBoth);
        console.log('Toggle persists, takes effect on next open, follows repeated chapter identity in both directions, never duplicates or overwrites the original');

        await shelf(page);
        await choose(page, 'mode-text.txt', 'text/plain', Buffer.from('A small ordinary TXT sample\n\nTXT still opens unchanged.'));
        await text(page, 'TXT still opens unchanged.').waitFor();
        assert.equal(await page.locator('.epub-chapter-nav').count(), 0);
        assert.deepEqual(errors, []);
        console.log('TXT remains independent of the EPUB mode');
    } finally {
        await page.close();
    }
});
