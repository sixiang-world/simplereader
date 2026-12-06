import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

// The synthetic checks run in the ordinary browser suite without a network.
// For the release gate, download the three pinned samples listed below and run:
// EPUB_FIDELITY_SAMPLES=/path/to/samples node test/browser-epub-original-fidelity.mjs
const sampleRelease = 'https://github.com/IDPF/epub3-samples/releases/download/20230704/';
const sampleSHA = {
    'page-blanche.epub': 'd2efb562f17d43cef50578d4d67dd7fd991f8f254b6f5a7c28bde7461ea783eb',
    'cole-voyage-of-life.epub': 'e38ed606ff604e638f737efaf66e0fd0b2997c3eab7432bcba9a00a81a925cf3',
    'kusamakura-japanese-vertical-writing.epub': '6d4d4ed5eda3f612e3263c54fa0f74ccfa87260f43e81bb58ea658636e52eeb7',
};
const originalFrame = '#content iframe[data-epub-original]';
const fixtureName = 'original-fidelity-qa.epub';
const evidenceDir = process.env.EPUB_FIDELITY_EVIDENCE;
const remoteAsset = 'https://assets.reader-qa.example.invalid/reference.png';
const startTitle = 'Publication fidelity starter chapter';
const landing = 'The same anchored reading passage';
const packageEntry = (id, href, type, props = '') =>
    '<item id="' + id + '" href="' + href + '" media-type="' + type + '"' +
    (props ? ' properties="' + props + '"' : '') + '/>';
const xhtml = (body, head = '') =>
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Reader QA</title>' +
    head + '</head><body>' + body + '</body></html>';

function png(width, height, color) {
    const rows = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) rows.set(color, y * (width * 3 + 1) + 1 + x * 3);
    }
    const hdr = Buffer.alloc(13);
    hdr.writeUInt32BE(width);
    hdr.writeUInt32BE(height, 4);
    hdr[8] = 8;
    hdr[9] = 2;
    function chunk(type, data) {
        const raw = Buffer.concat([Buffer.from(type), data]);
        let crc = -1;
        for (const b of raw) {
            crc ^= b;
            for (let i = 0; i < 8; i++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0);
        }
        const n = Buffer.alloc(4);
        const sum = Buffer.alloc(4);
        n.writeUInt32BE(data.length); sum.writeUInt32BE((crc ^ -1) >>> 0);
        return Buffer.concat([n, raw, sum]);
    }
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', hdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

async function fixture() {
    const zip = new JSZip();
    const put = (path, data) => zip.file('OPS/' + path, data);
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    const entries = [
        ['one','text/one.xhtml','application/xhtml+xml'], ['two','text/two.xhtml','application/xhtml+xml'],
        ['nav','nav.xhtml','application/xhtml+xml','nav'], ['style','css/book.css','text/css'], ['nested','css/nested.css','text/css'],
        ['wide','images/wide.png','image/png'], ['icon','images/icon.png','image/png'], ['portrait','images/portrait.png','image/png'],
        ['svg','images/diagram.svg','image/svg+xml'], ['font','font/test.woff2','font/woff2'],
    ];
    put('book.opf', '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="bk">' +
        '<metadata><dc:identifier id="bk">urn:yijian:reader-qa</dc:identifier><dc:title>Original fidelity QA</dc:title><dc:language>en</dc:language></metadata><manifest>' +
        entries.map(x => packageEntry(...x)).join('') +
        '</manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>');
    put('nav.xhtml', xhtml('<nav epub:type="toc"><ol><li><a href="text/one.xhtml#opening">QA opening</a><ol>' +
        '<li><a href="text/two.xhtml#landing">QA nested landing</a></li></ol></li></ol></nav>'));
    const head = '<link rel="stylesheet" href="../css/book.css"/><style>.inline-width {width:37%;height:auto}</style>';
    put('text/one.xhtml', xhtml('<h2 id="opening">' + startTitle + '</h2><p id="font-example">一 English text next to a font sample.</p>' +
        '<p>Text <img id="inline-icon" width="24" height="16" src="../images/icon.png" alt="Authored inline icon"/> next to icon.</p>' +
        '<figure id="authored-figure"><img class="from-import" src="../images/wide.png" alt="Authored illustration"/>' +
        '<figcaption id="figure-caption">The original drawing caption</figcaption></figure>' +
        '<figure id="css-figure"><img class="inline-width" src="../images/wide.png" alt="Percent illustration"/><figcaption>Percent caption</figcaption></figure>' +
        '<p><img id="package-svg" src="../images/diagram.svg" alt="Local SVG diagram"/></p>' +
        '<table id="original-table"><thead><tr><th colspan="2">Header cells</th></tr></thead><tbody><tr><td>Alpha</td><td>Beta</td></tr></tbody></table>' +
        '<figure class="portrait-qa"><img src="../images/portrait.png" alt="Tall reference illustration"/><figcaption>Tall reference illustration</figcaption></figure>' +
        '<p><img src="' + remoteAsset + '" alt="Unconfigured remote photo"/></p>' +
        '<p><a id="go-landing" href="two.xhtml#landing">Go to the anchored passage</a></p>', head));
    put('text/two.xhtml', xhtml('<h2>QA second chapter</h2>' +
        Array.from({ length: 28 }, (_, i) => '<p>Ordinary filler number ' + i + ' for locating the passage after a viewport.</p>').join('') +
        '<p id="landing">' + landing + '</p>' +
        '<p><a href="one.xhtml#opening">Return to opening</a></p>', head));
    put('css/book.css', '@import "./nested.css"; @font-face {font-family: QAEmbedded; src:url("../font/test.woff2") format("woff2");}' +
        '#font-example {font-family: QAEmbedded, serif;} figure {margin-inline: 0;} table {border-collapse: separate;border-spacing: 5px}');
    put('css/nested.css', 'figure .from-import {width:320px;height:auto} #figure-caption {color:rgb(173,58,20);text-align:center}');
    put('images/wide.png', png(800, 400, [21, 115, 134]));
    put('images/icon.png', png(192, 128, [112, 71, 143]));
    put('images/portrait.png', png(520, 780, [160, 90, 57]));
    put('images/diagram.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="80" viewBox="0 0 180 80"><rect width="180" height="80" fill="#8b4528"/></svg>');
    put('font/test.woff2', await readFile(new URL('../client/fonts/LXGWWenKaiScreen_sub.woff2', import.meta.url)));
    return zip.generateAsync({ type: 'nodebuffer' });
}

async function boot(page, url) {
    const target = new URL(url);
    target.searchParams.set('auto_open_last_book', 'false');
    await page.goto(target.toString());
    await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
    if (await page.locator('.changelog-popup').isVisible()) {
        await page.keyboard.press('Escape');
        await page.locator('.changelog-popup').waitFor({ state: 'hidden' });
    }
}

async function choose(page, buffer, name, mimeType = 'application/epub+zip') {
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#open-reader-files').click();
    await (await chooser).setFiles({ buffer, name, mimeType });
}

async function original(page, index, layout = 'reflowable') {
    await page.locator('#content[data-epub-layout=original]').waitFor();
    await page.waitForFunction(i => document.getElementById('content')?.dataset.epubChapter === String(i), index);
    const iframe = page.locator(originalFrame + '[data-layout=' + layout + ']').first();
    await iframe.waitFor();
    return iframe.contentFrame();
}

async function nav(page, target) {
    const details = page.locator('#reader-bookmarks');
    if (!(await details.evaluate(el => el.open))) await page.locator('#reader-navigation').click();
    const menu = page.locator('.epub-chapter-nav');
    const button = typeof target === 'number' ?
        menu.locator('[data-epub-chapter="' + target + '"]').first() :
        menu.getByRole('button', { name: target, exact: true });
    await button.click();
}

async function capture(page, file) {
    if (!evidenceDir) return;
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(260); // let reader tooltips fade, not part of assertion timing
    await page.screenshot({ path: resolve(evidenceDir, file), animations: 'disabled' });
}

function dimensions(locator) {
    return locator.evaluate(async el => {
        await el.decode();
        const r = el.getBoundingClientRect();
        return { natural: [el.naturalWidth, el.naturalHeight], width: r.width, height: r.height };
    });
}

async function sourceBytes(page, name) {
    return page.evaluate(async name => {
        const db = await new Promise((ok, no) => {
            const req = indexedDB.open('SimpleTextReader'); req.onsuccess = () => ok(req.result); req.onerror = () => no(req.error);
        });
        try {
            const files = await new Promise((ok, no) => {
                const req = db.transaction('bookfiles').objectStore('bookfiles').getAll();
                req.onsuccess = () => ok(req.result); req.onerror = () => no(req.error);
            });
            const row = files.find(x => x.displayName === name);
            if (!row) return null;
            const hash = await crypto.subtle.digest('SHA-256', await row.data.arrayBuffer());
            return { id: row.name, hash: [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('') };
        } finally { db.close(); }
    }, name);
}

async function reopen(page, id) {
    await page.locator('.bookshelf [data-book-id=' + JSON.stringify(id) + '] .cover-container').click();
}

async function ensureAnchor(page, id, mode) {
    const content = mode === 'original' ? page.frameLocator(originalFrame) : page.locator('#content');
    const passage = content.getByText(landing, { exact: true });
    await passage.waitFor();
    let visible = false;
    for (let retry = 0; retry < 40 && !visible; retry++) {
        visible = await passage.evaluate(el => {
            const r = el.getBoundingClientRect(), w = el.ownerDocument.defaultView;
            return r.left < w.innerWidth && r.right > 0 && r.top < w.innerHeight && r.bottom > 0;
        });
        if (!visible) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(visible, 'saved author anchor must actually be visible after reopening in ' + mode);
    await page.waitForFunction(bookId => {
        const p = JSON.parse(localStorage.getItem('simplereader:book:' + encodeURIComponent(bookId) + ':position') || 'null');
        return p?.path === 'OPS/text/two.xhtml' && p.fragment === 'landing';
    }, id);
}

async function legacyProfile(browser, url, buffer) {
    const p = await browser.newPage();
    p.setDefaultTimeout(12000);
    try {
        await p.addInitScript(() => {
            if (sessionStorage.getItem('legacy-profile-seed')) return;
            localStorage.setItem('epub_chapter_mode', 'true');
            sessionStorage.setItem('legacy-profile-seed', '1');
        });
        await boot(p, url);
        await choose(p, buffer, fixtureName);
        await p.locator('#content').getByText(startTitle, { exact: true }).waitFor();
        assert.equal(await p.locator(originalFrame).count(), 0, 'old stored chapter-mode choice remains in classic layout');
        await p.locator('#setting-btn').click();
        await p.locator('#setting-tab-reader').click();
        const option = p.locator('#setting_epub_original_layout');
        assert.equal(await option.isChecked(), false, 'migration is reflected in Settings');
        await option.locator('..').locator('.switch__gfx').click();
        assert.equal(await option.isChecked(), true);
        await p.keyboard.press('Escape');
        await p.locator('#settings-overlay').waitFor({ state: 'hidden' });
        assert.equal(await p.locator(originalFrame).count(), 0, 'setting applies on the next open, not midway through a book');
        const row = await sourceBytes(p, fixtureName);
        await boot(p, url);
        await reopen(p, row.id);
        const frame = await original(p, 0);
        await frame.getByText(startTitle, { exact: true }).waitFor();
    } finally { await p.close(); }
}

async function synthetic(browser, url) {
    const buffer = await fixture();
    await legacyProfile(browser, url, buffer);
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    desktop.setDefaultTimeout(16000);
    let remoteRequests = 0;
    try {
        await desktop.route(remoteAsset, route => { remoteRequests++; return route.abort(); });
        await boot(desktop, url);
        await choose(desktop, buffer, fixtureName);
        let frame = await original(desktop, 0);
        await frame.getByText(startTitle, { exact: true }).waitFor();
        const authored = await dimensions(frame.getByAltText('Authored illustration'));
        assert.deepEqual(authored.natural, [800, 400]);
        assert.ok(Math.abs(authored.width - 320) <= 1 && Math.abs(authored.height - 160) <= 1, 'the imported 320px rule preserves the authored raster size');
        const icon = await dimensions(frame.getByAltText('Authored inline icon'));
        assert.deepEqual(icon.natural, [192, 128]);
        assert.ok(Math.abs(icon.width - 24) <= 1 && Math.abs(icon.height - 16) <= 1, 'authored inline icon must not enlarge to its intrinsic size');
        const percent = await frame.locator('#css-figure img').evaluate(e => e.getBoundingClientRect().width / e.parentElement.getBoundingClientRect().width);
        assert.ok(Math.abs(percent - .37) < .015, 'an authored percentage width remains relative to the figure');
        assert.equal(await frame.locator('#figure-caption').innerText(), 'The original drawing caption');
        assert.equal(await frame.locator('#figure-caption').evaluate(e => getComputedStyle(e).color), 'rgb(173, 58, 20)');
        assert.deepEqual((await dimensions(frame.getByAltText('Local SVG diagram'))).natural, [180, 80]);
        assert.equal(await frame.locator('#original-table th').getAttribute('colspan'), '2');
        assert.equal(await frame.locator('#original-table').evaluate(e => getComputedStyle(e).borderSpacing), '5px');
        assert.equal(await frame.locator('#font-example').evaluate(async e => {
            const loaded = await e.ownerDocument.fonts.load('16px QAEmbedded', '一');
            return loaded.length && loaded[0].status;
        }), 'loaded', 'packaged WOFF2 must really decode, not quietly use a fallback');
        assert.equal(remoteRequests, 0, 'ordinary foreign image must not make a request');
        assert.equal(await desktop.locator('html').getAttribute('data-theme'), 'light');
        await desktop.locator('#darkmode-toggle-btn').click();
        await desktop.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
        frame = await original(desktop, 0);
        assert.equal((await dimensions(frame.getByAltText('Authored illustration'))).width, authored.width, 'theme changes do not alter illustration layout');
        const portrait = frame.getByAltText('Tall reference illustration', { exact: true });
        await portrait.scrollIntoViewIfNeeded();
        const positionBeforeViewer = await portrait.evaluate(e => e.ownerDocument.scrollingElement.scrollTop);
        await portrait.dblclick();
        const viewer = desktop.locator('dialog.epub-image-viewer');
        await viewer.waitFor();
        await viewer.getByRole('button', { name: /原始大小|original size|actual size/i }).click();
        const originalArt = await dimensions(viewer.getByAltText('Tall reference illustration'));
        assert.ok(Math.abs(originalArt.width - 520) <= 1 && Math.abs(originalArt.height - 780) <= 1, 'actual-size view matches original portrait bitmap size');
        await desktop.keyboard.press('Escape');
        await viewer.waitFor({ state: 'detached' });
        assert.equal(await portrait.evaluate(e => e.ownerDocument.scrollingElement.scrollTop), positionBeforeViewer, 'closing the image viewer preserves the paragraph viewport');
        const row = await sourceBytes(desktop, fixtureName);
        assert.equal(row?.hash, createHash('sha256').update(buffer).digest('hex'), 'original EPUB remains byte-identical in the local library');

        await frame.getByRole('link', { name: 'Go to the anchored passage' }).click();
        await original(desktop, 1);
        await ensureAnchor(desktop, row.id, 'original');
        await nav(desktop, 'QA opening');
        await original(desktop, 0);
        await desktop.locator('#reader-search-button').click();
        const search = desktop.locator('#searchDlg .search-txt');
        await search.fill(landing);
        await search.press('Enter');
        await original(desktop, 1);
        await ensureAnchor(desktop, row.id, 'original');
        await nav(desktop, 'QA opening');
        await original(desktop, 0);
        await nav(desktop, 'QA nested landing');
        await original(desktop, 1);
        await ensureAnchor(desktop, row.id, 'original');

        await boot(desktop, url + '?epub_original_layout=false&epub_chapter_mode=true');
        await reopen(desktop, row.id);
        await ensureAnchor(desktop, row.id, 'classic');
        assert.equal(await desktop.locator(originalFrame).count(), 0, 'the classic rendering path remains available');
        await nav(desktop, 'QA opening');
        await desktop.locator('#content').getByText(startTitle, { exact: true }).waitFor();
        await nav(desktop, 'QA nested landing');
        await ensureAnchor(desktop, row.id, 'classic');
        await boot(desktop, url + '?epub_original_layout=true');
        await reopen(desktop, row.id);
        await original(desktop, 1);
        await ensureAnchor(desktop, row.id, 'original');

        // Re-open from IndexedDB while the service worker serves the UI offline.
        await desktop.waitForFunction(() => navigator.serviceWorker?.controller !== null && !!navigator.serviceWorker?.controller);
        await desktop.context().setOffline(true);
        await boot(desktop, url + '?epub_original_layout=true');
        await reopen(desktop, row.id);
        await original(desktop, 1);
        await ensureAnchor(desktop, row.id, 'original');
        await nav(desktop, 'QA opening');
        frame = await original(desktop, 0);
        assert.ok((await dimensions(frame.getByAltText('Authored illustration'))).width > 0);
        assert.equal(remoteRequests, 0);
    } finally {
        await desktop.close();
    }
}

async function realSample(page, url, name) {
    const path = resolve(process.env.EPUB_FIDELITY_SAMPLES, name);
    assert.ok(existsSync(path), 'missing official sample: ' + sampleRelease + name);
    const buffer = await readFile(path);
    assert.equal(createHash('sha256').update(buffer).digest('hex'), sampleSHA[name]);
    await boot(page, url + '?epub_original_layout=true');
    await choose(page, buffer, name);
}

async function fixedGeometry(page, alt, width, height) {
    // A spread can place the visible target in either iframe; use the loaded frame rather than rely on slot order.
    let measure;
    for (let retry = 0; retry < 100 && !measure; retry++) {
        for (const iframe of await page.locator(originalFrame + '[data-layout=fixed]').all()) {
            const f = iframe.contentFrame();
            const image = f.getByAltText(alt, { exact: true });
            if (!(await image.count())) continue;
            const size = await dimensions(image);
            const box = await iframe.boundingBox();
            const viewport = await image.evaluate(i => [i.ownerDocument.defaultView.innerWidth, i.ownerDocument.defaultView.innerHeight]);
            if (box?.width && box.height) measure = { size, box, viewport };
        }
        if (!measure) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(measure, 'no fixed frame painted ' + alt);
    assert.deepEqual(measure.viewport, [width, height], 'the inner fixed page uses the authored canvas dimensions');
    assert.ok(Math.abs(measure.box.width / measure.box.height - width / height) < .025, 'fixed page viewport scales proportionately');
    assert.ok(measure.box.width > 0 && measure.box.height > 0, 'fixed frame is visible');
    return { native: measure.size.natural, shown: [Math.round(measure.box.width), Math.round(measure.box.height)] };
}

async function real(browser, url) {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 640 }]) {
        let page = await browser.newPage({ viewport });
        page.setDefaultTimeout(16000);
        try {
            await realSample(page, url, 'page-blanche.epub');
            await original(page, 0, 'fixed');
            const cover = await fixedGeometry(page, 'cover', 1200, 1577);
            await nav(page, 2);
            await original(page, 2, 'fixed');
            const pageOne = await fixedGeometry(page, 'page 1', 1200, 1577);
            assert.ok(await page.locator(originalFrame + '[data-page-spread=right]').count() >= 1, 'the authored right-page slot is retained');
            if (viewport.width >= 1200) {
                await nav(page, 3);
                await original(page, 3, 'fixed');
                const left = page.locator(originalFrame + '[data-page-spread=left]');
                const right = page.locator(originalFrame + '[data-page-spread=right]');
                await left.waitFor();
                await right.waitFor();
                const l = await left.boundingBox(), r = await right.boundingBox();
                assert.ok(l.x + l.width <= r.x + 2 && Math.abs(l.y - r.y) <= 2, 'two-page spread is rendered left-to-right with no overlap');
                const primary = page.locator(originalFrame + '[data-epub-primary]');
                await primary.contentFrame().locator('img').first().click();
                await page.keyboard.press('=');
                await primary.evaluate((f, oldWidth) => {
                    if (f.getBoundingClientRect().width <= oldWidth) throw new Error('Fixed layout zoom did not enlarge the page');
                }, l.width);
                await page.keyboard.press('0');
                await page.setViewportSize({ width: 550, height: 700 });
                await page.waitForFunction(selector => document.querySelectorAll(selector).length === 1, originalFrame);
                await original(page, 3, 'fixed');
            }
            console.log('Page Blanche', viewport, cover, pageOne);
        } finally { await page.close(); }
        page = await browser.newPage({ viewport });
        page.setDefaultTimeout(16000);
        try {
            await realSample(page, url, 'cole-voyage-of-life.epub');
            await original(page, 0);
            await nav(page, 1);
            let frame = await original(page, 1);
            await frame.getByRole('heading', { name: 'Childhood', exact: true }).waitFor();
            await nav(page, 2);
            await original(page, 2, 'fixed');
            if (viewport.width >= 1200) await capture(page, 'voyage-fixed-after-1440.png');
            const painting = await fixedGeometry(page, "full-screen image of Thomas Cole's painting 'Childhood'", 1024, 697);
            await nav(page, 3);
            frame = await original(page, 3);
            await frame.getByRole('heading', { name: 'Youth', exact: true }).waitFor();
            console.log('Voyage of Life', viewport, painting, 'reflowable → fixed → reflowable');
        } finally { await page.close(); }
        page = await browser.newPage({ viewport });
        page.setDefaultTimeout(20000);
        try {
            await realSample(page, url, 'kusamakura-japanese-vertical-writing.epub');
            await original(page, 0);
            await nav(page, 2);
            const frame = await original(page, 2);
            await frame.locator('ruby rt').first().waitFor({ state: 'attached' });
            const writing = await frame.locator('html').evaluate(e => getComputedStyle(e).writingMode);
            assert.equal(writing, 'vertical-rl');
            assert.equal(await frame.locator('html').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(255, 244, 231)', 'publisher paper color is retained in original mode');
            const annotationCount = await frame.locator('ruby rt').count();
            assert.equal(annotationCount, 394);
            if (viewport.width >= 1200) await capture(page, 'kusamakura-after-1440.png');
            await frame.getByRole('heading', { name: '一', exact: true }).first().click();
            const frameBox = await page.locator(originalFrame).first().boundingBox();
            const startX = await frame.locator('html').evaluate(e => e.ownerDocument.scrollingElement.scrollLeft);
            await page.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
            await page.mouse.wheel(0, 480);
            await page.waitForFunction(({ selector, startX }) => {
                const f = document.querySelector(selector);
                return Math.abs((f?.contentDocument?.scrollingElement?.scrollLeft ?? startX) - startX) > 20;
            }, { selector: originalFrame, startX });
            assert.equal(await page.locator('#content').getAttribute('data-epub-chapter'), '2', 'a regular wheel advances within vertical Japanese text, not to another chapter');
            await page.mouse.wheel(0, 50000);
            await page.waitForFunction(selector => {
                const scroller = document.querySelector(selector)?.contentDocument?.scrollingElement;
                return scroller && Math.abs(scroller.scrollLeft) >= scroller.scrollWidth - scroller.clientWidth - 2;
            }, originalFrame);
            assert.equal(await page.locator('#content').getAttribute('data-epub-chapter'), '2', 'ordinary wheel can reach the final columns without leaving the chapter');
            await page.keyboard.press('ArrowLeft');
            await original(page, 3);
            console.log('Kusamakura', viewport, writing, 'ruby:', annotationCount, 'normal wheel reaches chapter end; RTL left arrow advances');
        } finally { await page.close(); }
    }
}

await withBrowserTest(async ({ browser, productionURL }) => {
    const url = productionURL + '/reader/';
    const selected = process.env.EPUB_FIDELITY_CASES || 'all';
    if (selected !== 'real') {
        await synthetic(browser, url);
        console.log('Synthetic EPUB: intrinsic sizes/CSS, font/SVG/table, figure/caption, zoom, search, outline, dark, anchors and offline reopen passed.');
    }
    if (selected !== 'synthetic' && process.env.EPUB_FIDELITY_SAMPLES) await real(browser, url);
    else console.log('Real IDPF samples not selected; set EPUB_FIDELITY_SAMPLES to run the release gate.');
});
