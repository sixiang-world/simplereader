import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR2sAAAAASUVORK5CYII=', 'base64'));
const first = 'Chapter One Source';
const second = 'Chapter Two Landing';
const noteOne = 'Same-chapter note text';
const noteExtra = 'Non-spine footnote text';
const url = 'https://external-image.example.invalid/page.png';
async function fixture(v2 = false) {
    const zip = new JSZip();
    zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>');
    const toc = v2 ? '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' :
        '<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>';
    zip.file('OPS/book.opf', `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Chapter sample</dc:title><dc:creator>Fixture author</dc:creator><dc:language>en</dc:language><dc:publisher>Sample press</dc:publisher><dc:subject>Sample category</dc:subject></metadata><manifest>${toc}
        <item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
        <item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>
        <item id="note" href="notes.xhtml" media-type="application/xhtml+xml"/>
        <item id="absent" href="missing.xhtml" media-type="application/xhtml+xml"/>
        <item id="p1" href="one.png" media-type="image/png"/>
        <item id="p2" href="two.png" media-type="image/png"/>
        </manifest><spine><itemref idref="one"/><itemref idref="two"/><itemref idref="absent"/></spine></package>`);
    if (v2) zip.file('OPS/toc.ncx', '<ncx><navMap><navPoint><navLabel><text>NCX First</text></navLabel><content src="one.xhtml#title"/><navPoint><navLabel><text>Nested NCX Two</text></navLabel><content src="two.xhtml#landing"/></navPoint></navPoint></navMap></ncx>');
    else zip.file('OPS/nav.xhtml', '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="one.xhtml#title">NAV First</a><ol><li><a href="two.xhtml#landing">Nested NAV Two</a></li></ol></li></ol></nav></body></html>');
    zip.file('OPS/one.xhtml', `<html><body><h2 id="title">${first}</h2><p><a href="two.xhtml#landing">Continue at bookmark</a></p>
        <p><a epub:type="noteref" href="#inline">Read first note</a> and <a epub:type="noteref" href="notes.xhtml#extra">Read other note</a></p>
        <aside epub:type="footnote" id="inline"><p>${noteOne}</p></aside>
        <p><img src="one.png" alt="First illustration"/></p><p><img src="${url}" alt="External fixture"/></p></body></html>`);
    zip.file('OPS/two.xhtml', `<html><body><h2>Second Heading</h2>${Array.from({length: 35}, (_, i) => `<p>Filler paragraph ${i} in the chapter</p>`).join('')}<p id="landing">${second}</p><p><img src="two.png" alt="Second illustration"/></p>
        <p><a epub:type="noteref" href="one.xhtml#inline">Read back note</a></p></body></html>`);
    zip.file('OPS/notes.xhtml', `<html><body><aside epub:type="footnote" id="extra"><p>${noteExtra}</p></aside></body></html>`);
    zip.file('OPS/one.png', png);
    zip.file('OPS/two.png', png);
    return zip.generateAsync({ type: 'nodebuffer' });
}

async function instrument(page) {
    await page.addInitScript(() => {
        window.epubReads = [];
        window.epubImageURLs = { created: [], revoked: [] };
        window.epubHold = false;
        window.epubHeld = false;
        window.epubTerminated = 0;
        const terminate = Worker.prototype.terminate;
        Worker.prototype.terminate = function () { window.epubTerminated++; return terminate.call(this); };
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...rest) {
            if (window.epubHold && message?.path === 'OPS/two.xhtml') { window.epubHeld = true; return; }
            if (typeof message?.path === 'string' && typeof message.format === 'string') window.epubReads.push(message.path);
            return post.call(this, message, ...rest);
        };
        const make = URL.createObjectURL.bind(URL);
        URL.createObjectURL = blob => {
            const value = make(blob);
            if (blob.type.startsWith('image/')) window.epubImageURLs.created.push(value);
            return value;
        };
        const revoke = URL.revokeObjectURL.bind(URL);
        URL.revokeObjectURL = value => { window.epubImageURLs.revoked.push(value); return revoke(value); };
    });
}

async function boot(page, url) {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
    const changelog = page.locator('.changelog-popup');
    if (await changelog.isVisible()) { await page.keyboard.press('Escape'); await changelog.waitFor({ state: 'hidden' }); }
}

function drop(page, buffer, name, type) {
    return page.evaluate(({ bytes, name, type }) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([Uint8Array.from(bytes)], name, { type }));
        document.getElementById('global-drop-overlay').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    }, { bytes: [...buffer], name, type });
}

await withBrowserTest(async ({ browser, baseURL, productionURL }) => {
    const v3 = await fixture();
    const p = await browser.newPage({ viewport: { width: 900, height: 640 } });
    p.setDefaultTimeout(12000);
    p.on('pageerror', error => console.error('Browser exception:', error.message));
    p.on('console', msg => { if (msg.type() === 'error') console.error('Browser console:', msg.text()); });
    try {
        let external = 0;
        await p.route(url, route => { external++; return route.fulfill({ body: png, contentType: 'image/png' }); });
        await instrument(p);
        await boot(p, productionURL + '/reader/?epub_chapter_mode=true');
        await drop(p, v3, 'chapter-fixture.epub', 'application/epub+zip');
        await p.locator('#content').getByText(first).waitFor();
        assert.equal(await p.locator('#content').getByText(second).count(), 0);
        assert.deepEqual((await p.evaluate(() => window.epubReads)).sort(), ['META-INF/container.xml','OPS/book.opf','OPS/nav.xhtml','OPS/one.png','OPS/one.xhtml']);
        const firstImage = await p.getByAltText('First illustration').getAttribute('src');
        assert.match(firstImage, /^blob:/);
        await p.waitForFunction(() => document.querySelector('#content img[alt="First illustration"]')?.naturalWidth === 1);
        assert.equal(external, 0);
        const sameNote = p.getByRole('link', { name: 'Read first note' });
        assert.equal(await sameNote.getAttribute('rel'), 'footnote');
        await sameNote.click();
        await p.locator('#footnotediv').getByText(noteOne).waitFor().catch(async error => {
            console.error('After first note click:', await p.evaluate(() => document.querySelector('#footnotediv')?.textContent));
            throw error;
        });
        assert.ok(!(await p.evaluate(() => window.epubReads)).includes('OPS/notes.xhtml'));
        await p.getByRole('link', { name: 'Read other note' }).click();
        await p.locator('#footnotediv').getByText(noteExtra).waitFor();
        assert.ok((await p.evaluate(() => window.epubReads)).includes('OPS/notes.xhtml'));
        assert.equal(await p.locator('#content').getByText(second).count(), 0);

        await p.getByRole('link', { name: 'Continue at bookmark' }).click();
        const landing = p.locator('#content').getByText(second);
        await landing.waitFor();
        await p.waitForFunction(() => Array.from(document.querySelectorAll('#content p')).some(el =>
            el.textContent.includes('Chapter Two Landing') && el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().top < 400));
        const before = await p.evaluate(() => Object.keys(localStorage).find(k => k.endsWith(':position')));
        assert.equal(JSON.parse(await p.evaluate(k => localStorage.getItem(k), before)).fragment, 'landing');
        await p.getByRole('link', { name: 'Read back note' }).click();
        await p.locator('#footnotediv').getByText(noteOne).waitFor();
        assert.equal(JSON.parse(await p.evaluate(k => localStorage.getItem(k), before)).fragment, 'landing');
        const secondImage = await p.getByAltText('Second illustration').getAttribute('src');
        assert.match(secondImage, /^blob:/);
        async function jumpByLabel(name) {
            if (!await p.locator('#reader-bookmarks').evaluate(el => el.open)) await p.locator('#reader-navigation').click();
            await p.locator('.epub-chapter-nav').getByRole('button', { name, exact: true }).click();
        }
        await jumpByLabel('Section 3');
        await p.getByText(/Missing EPUB chapter: OPS\/missing.xhtml/).first().waitFor();
        assert.equal(await landing.isVisible(), true);
        await jumpByLabel('NAV First');
        await p.locator('#content').getByText(first).waitFor();
        await jumpByLabel('Nested NAV Two');
        await landing.waitFor();

        await jumpByLabel('NAV First');
        await p.locator('#content').getByText(first).waitFor();
        await p.locator('#page-next a').click();
        await p.locator('#content').getByText('Second Heading').waitFor();
        await p.locator('#page-prev a').click();
        await p.locator('#content').getByText(first).waitFor();

        const original = await p.evaluate(async () => {
            const db = await new Promise((resolve,reject) => {
                const request = indexedDB.open('SimpleTextReader');
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            const records = async name => await new Promise((resolve,reject) => {
                const request = db.transaction(name).objectStore(name).getAll();
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            try {
                const row = (await records('bookfiles')).find(item => item.displayName === 'chapter-fixture.epub');
                const cached = (await records('bookProcessed')).find(item => item.name === row.name);
                const sha = await crypto.subtle.digest('SHA-256', await row.data.arrayBuffer());
                return { sha: Array.from(new Uint8Array(sha), b => b.toString(16).padStart(2, '0')).join(''),
                    metadata: row.epubMeta, cached: Boolean(cached?.file_content_chunks?.length) };
            } finally { db.close(); }
        });
        assert.equal(original.sha, createHash('sha256').update(v3).digest('hex'));
        assert.equal(original.metadata.author, 'Fixture author');
        assert.equal(original.metadata.language, 'en');
        assert.equal(original.metadata.publisher, 'Sample press');
        assert.deepEqual(original.metadata.subjects, ['Sample category']);
        assert.equal(original.cached, false);

        await jumpByLabel('NAV First');
        await p.locator('#content').getByText(first).waitFor();
        await p.evaluate(() => { window.epubHold = true; });
        const previousTerminations = await p.evaluate(() => window.epubTerminated);
        await p.getByRole('link', { name: 'Continue at bookmark' }).click();
        await p.waitForFunction(() => window.epubHeld);
        await drop(p, Buffer.from('Switching safely to TXT\nSecond text-only line'), 'switch.txt', 'text/plain');
        await p.locator('#content').getByText('Second text-only line').waitFor();
        const revoked = await p.evaluate(() => window.epubImageURLs.revoked);
        assert.ok(revoked.includes(firstImage) && revoked.includes(secondImage));
        assert.ok((await p.evaluate(() => window.epubTerminated)) > previousTerminations);
        assert.equal(await landing.count(), 0, 'cancelled second chapter must not replace the TXT');
        assert.equal(external, 0);
    } finally { await p.close(); }

    const privatePage = await browser.newPage();
    try {
        await boot(privatePage, productionURL + '/?anonymous_mode=true&epub_chapter_mode=true');
        await drop(privatePage, v3, 'anonymous-fixture.epub', 'application/epub+zip');
        await privatePage.locator('#content').getByText(first).waitFor();
        await privatePage.getByRole('link', { name: 'Continue at bookmark' }).click();
        await privatePage.locator('#content').getByText(second).waitFor();
        const persisted = await privatePage.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const r = indexedDB.open('SimpleTextReader');
                r.onsuccess = () => resolve(r.result);
                r.onerror = () => reject(r.error);
            });
            try {
                const count = db.objectStoreNames.contains('bookfiles') ? await new Promise((resolve, reject) => {
                    const r = db.transaction('bookfiles').objectStore('bookfiles').count();
                    r.onsuccess = () => resolve(r.result);
                    r.onerror = () => reject(r.error);
                }) : 0;
                return { count, keys: Object.keys(localStorage).filter(k => k.startsWith('simplereader:book:')) };
            } finally { db.close(); }
        });
        assert.deepEqual(persisted, { count: 0, keys: [] });
    } finally { await privatePage.close(); }

    const q = await browser.newPage();
    q.setDefaultTimeout(12000);
    // These resumes deliberately reopen from the shelf. The previous open can
    // write the recent-book pointer after the chapter is already visible.
    const legacyURL = baseURL + '/?epub_chapter_mode=true&auto_open_last_book=false';
    try {
        await instrument(q);
        await boot(q, legacyURL);
        const legacy = await q.evaluate(async bytes => {
            const { FileHandler } = await import('/client/src/modules/file/file-handler.js');
            const C = await import('/client/src/config/index.js');
            const { writeBookProgress } = await import('/client/src/core/book-progress.js');
            await FileHandler.handleEpubFile(new File([Uint8Array.from(bytes)], 'legacy.epub', { type: 'application/epub+zip' }));
            const index = C.VARS.FRAGMENT_TO_LINE['OPS/two.xhtml#landing'];
            writeBookProgress(C.VARS.BOOK_ID, 'line', index);
            localStorage.removeItem('STR-Filename');
            return { id: C.VARS.BOOK_ID, index };
        }, [...await fixture(true)]);
        await boot(q, legacyURL);
        await q.locator(`.bookshelf [data-book-id="${legacy.id}"] .cover-container`).click();
        await q.locator('#content').getByText(second).waitFor();
        const fields = () => q.evaluate(id => {
            const prefix = 'simplereader:book:' + encodeURIComponent(id) + ':';
            return { old: localStorage.getItem(prefix + 'line'), position: JSON.parse(localStorage.getItem(prefix + 'position')) };
        }, legacy.id);
        let resumed = await fields();
        assert.equal(resumed.old, String(legacy.index));
        assert.equal(resumed.position.path, 'OPS/two.xhtml');
        assert.equal(resumed.position.fragment, 'landing');
        await q.locator('#reader-navigation').click();
        await q.locator('.epub-chapter-nav').getByRole('button', { name: 'NCX First', exact: true }).click();
        await q.locator('#content').getByText(first).waitFor();
        resumed = await fields();
        assert.equal(resumed.old, String(legacy.index));
        assert.equal(resumed.position.path, 'OPS/one.xhtml');
        await q.evaluate(() => localStorage.removeItem('STR-Filename'));
        await boot(q, legacyURL);
        await q.locator(`.bookshelf [data-book-id="${legacy.id}"] .cover-container`).click();
        await q.locator('#content').getByText(first).waitFor();
        assert.ok(!(await q.evaluate(() => window.epubReads)).includes('OPS/two.xhtml'), 'legacy conversion happens at most once');
        assert.equal((await fields()).old, String(legacy.index));
        await q.evaluate(async id => {
            const { clearBookProgress } = await import('/client/src/core/book-progress.js');
            clearBookProgress(id);
            localStorage.removeItem('STR-Filename');
        }, legacy.id);
        await boot(q, legacyURL);
        await q.locator(`.bookshelf [data-book-id="${legacy.id}"] .cover-container`).click();
        await q.locator('#content').getByText(first).waitFor();
        assert.ok(!(await q.evaluate(() => window.epubReads)).includes('OPS/two.xhtml'), 'cleared legacy and chapter progress stays cleared');
        assert.equal(await q.evaluate(id => localStorage.getItem('simplereader:book:' + encodeURIComponent(id) + ':position'), legacy.id), '');
        console.log('EPUB Worker reads current chapter only; EPUB 2/3 navigation, legacy line, footnotes, images and original round-trip passed');
    } finally { await q.close(); }
});
