import { waitForHit } from './helpers/search-hit.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import JSZip from 'jszip';
import { buildOfflineAssets } from '../build-tools/offline-build.mjs';
import { launchBrowserProfile } from './helpers/browser.mjs';
import { matchingRules } from './helpers/edgeone.mjs';

const project = resolve(import.meta.dirname, '..');
const dist = join(project, 'dist');
const scratch = await mkdtemp(join(tmpdir(), 'simplereader-pwa-'));
const profile = join(scratch, 'chrome');
const bDist = join(scratch, 'build-b');
const trueLegacy = process.env.SIMPLE_READER_PRE_PWA_DIST ? resolve(process.env.SIMPLE_READER_PRE_PWA_DIST) : null;
const query = '?ui_language=en&auto_open_last_book=false&t2s_enabled=true&t2s_auto_detect=false&epub_chapter_mode=true';
const mime = { '.html':'text/html', '.js':'application/javascript', '.mjs':'application/javascript',
    '.css':'text/css', '.json':'application/json',
    '.png':'image/png', '.svg':'image/svg+xml', '.woff2':'font/woff2' };
const sha = buffer => createHash('sha256').update(buffer).digest('hex');
const a = JSON.parse(await readFile(join(dist, 'reader-offline-assets.json'), 'utf8'));
const edgeone = JSON.parse(await readFile(join(dist, 'edgeone.json'), 'utf8'));
assert.ok(a.bytes < 6 * 1024 * 1024, 'base offline package excludes optional font packs');

const fixture = new JSZip();
fixture.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>');
fixture.file('OPS/book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>離線 EPUB</dc:title><dc:language>zh-TW</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>');
fixture.file('OPS/one.xhtml', '<html><body><h2 id="one">Offline section one</h2><p>First stable EPUB passage.</p></body></html>');
fixture.file('OPS/two.xhtml', '<html><body><h2 id="two">Offline section two</h2><p>離線跨章關鍵詞：閱讀測試。</p></body></html>');
const epub = await fixture.generateAsync({ type: 'nodebuffer' });
const txt = Buffer.from(['離線純文字的閱讀測試。', 'Local TXT original retained.'].join('\n'));
const docs = { 'offline-txt.txt': txt, 'offline-book.epub': epub };

let phase = 'a';
let disconnected = false;
let failedReads = 0;
let staleHelp = false;
const server = createServer(async (req, res) => {
    try {
        if (disconnected) { req.socket.destroy(); return; }
        let pathname = new URL(req.url, 'http://localhost').pathname;
        const subpath = pathname.startsWith('/reader/');
        if (subpath) pathname = pathname.slice('/reader'.length);
        let base = subpath && (phase === 'broken' || phase === 'b') ? bDist : dist;
        const isRetiring = subpath && phase === 'retire';
        if (isRetiring) base = pathname === '/reader-sw.js' ? bDist : (trueLegacy ?? dist);
        const realPath = isRetiring && pathname === '/reader-sw.js' ? '/reader-sw-rollback.js' : pathname;
        const path = resolve(base, '.' + (realPath === '/' ? '/index.html' : realPath));
        if (!path.startsWith(base + sep)) throw Error('Outside static root');
        if (subpath && phase === 'broken' && pathname === '/client/lib/opencc/full.js') {
            failedReads++;
            res.writeHead(404); res.end('intentionally missing candidate translation bundle'); return;
        }
        let body = await readFile(path);
        if (subpath && staleHelp && pathname === "/help.json") body = Buffer.from("{}");
        if (isRetiring && !trueLegacy && path.endsWith('index.html')) {
            body = Buffer.from(body.toString('utf8').replace(/<meta name="reader-build"[^>]*>/g, ''));
        }
        // The platform returned octet-stream for .webmanifest without its
        // explicit override. Let the actual uploaded rules supply it here.
        const overrides = Object.fromEntries(matchingRules(edgeone, pathname).flatMap(rule =>
            rule.headers.map(({ key, value }) => [key.toLowerCase(), value])));
        res.writeHead(200, { 'content-type': mime[extname(path)] || 'application/octet-stream',
            'cache-control': 'public, max-age=31536000', ...overrides });
        res.end(body);
    } catch { res.writeHead(404); res.end('Not found'); }
});
let browser;
try {
    // Build B from the same real app with one changed ordinary mutable resource.
    // This goes through the same manifest/hash generator as production.
    await cp(dist, bDist, { recursive: true });
    const help = join(bDist, 'help.json');
    await writeFile(help, (await readFile(help, 'utf8')) + '\n');
    buildOfflineAssets(project, bDist);
    const b = JSON.parse(await readFile(join(bDist, 'reader-offline-assets.json'), 'utf8'));
    assert.notEqual(a.build, b.build);
    if (trueLegacy) assert.doesNotMatch(await readFile(join(trueLegacy, 'index.html'), 'utf8'), /name="reader-build"/);
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const root = `http://127.0.0.1:${server.address().port}/`;
    const reader = root + 'reader/';
    const prefix = scope => 'simplereader:web:v1:' + encodeURIComponent(scope) + ':';
    const htmlBuild = page => page.locator('meta[name="reader-build"]').getAttribute('content');

    async function setupBrowser(offline = false) {
        browser = await launchBrowserProfile(profile, { viewport: { width: 980, height: 680 } });
        if (offline) await browser.setOffline(true);
    }
    async function landing(page, path) {
        page.setDefaultTimeout(17000);
        await page.goto(path + query);
        await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
        const log = page.locator('.changelog-popup');
        if (await log.isVisible()) { await page.keyboard.press('Escape'); await log.waitFor({ state: 'hidden' }); }
    }
    async function ready(page, scope, build, viewFooter = false) {
        await page.locator('#reader-offline-status[data-offline-state="ready"]').waitFor({ state: 'attached', timeout: 25000 });
        assert.equal(await htmlBuild(page), build);
        assert.equal(await page.evaluate(() => navigator.serviceWorker.controller.scriptURL), scope + 'reader-sw.js');
        assert.equal(await page.evaluate(async scope => (await navigator.serviceWorker.getRegistration(scope)).scope, scope), scope);
        if (viewFooter) {
            await page.locator('#setting-btn').click();
            await page.locator('#setting-tab-general').click();
            const footer = page.locator('#general > #settings-backup-migration + #reader-offline-status:last-child[role="status"]');
            await footer.getByText(/ready.*offline|offline.*ready/i).waitFor();
            await footer.scrollIntoViewIfNeeded();
            const config = await page.locator('#settings-file-import').boundingBox();
            const status = await footer.boundingBox();
            assert.ok(config && status && status.y >= config.y + config.height, 'offline status appears after both backup sections');
            await page.locator('#settings-close').click();
        }
    }
    async function selectFile(page, name) {
        const dialog = page.waitForEvent('filechooser');
        await page.locator('#open-reader-files').click();
        await (await dialog).setFiles({ name, mimeType: name.endsWith('.epub') ? 'application/epub+zip' : 'text/plain', buffer: docs[name] });
    }
    async function shelf(page) {
        // Native Escape exits a book; if the bookmark popover has focus the
        // first press only closes it, as intended.
        if (await page.locator('#reader-bookmarks').evaluate(el => el.open)) {
            await page.locator('#reader-bookmarks summary').focus();
            await page.keyboard.press('Escape');
        }
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.querySelector('#dropZone')?.style.visibility !== 'hidden');
    }
    async function openBook(page, name, marker) {
        await page.locator(`.bookshelf [data-filename="${name}"] .cover-container`).click();
        await page.locator('#content').getByText(marker).waitFor();
    }
    async function saveBookmark(page) {
        const menu = page.locator('#reader-bookmarks');
        await menu.locator('summary').click();
        await menu.getByRole('button', { name: 'Bookmark this position' }).click();
        await menu.getByRole('status').getByText('Bookmark added').waitFor();
    }
    async function searchEpub(page) {
        await page.keyboard.press('f');
        const search = page.locator('#searchDlg');
        await search.locator('input[type=text]').fill('跨章关键词');
        await search.locator('.search-down').click();
        await waitForHit(page, '跨章关键词');
        await page.keyboard.press('Escape');
    }
    async function snapshot(page) {
        return page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const r = indexedDB.open('SimpleTextReader');
                r.onsuccess = () => resolve(r.result);
                r.onerror = () => reject(r.error);
            });
            try {
                const rows = await new Promise((resolve, reject) => {
                    const r = db.transaction('bookfiles').objectStore('bookfiles').getAll();
                    r.onsuccess = () => resolve(r.result);
                    r.onerror = () => reject(r.error);
                });
                const books = await Promise.all(rows.map(async row => {
                    const key = 'simplereader:book:' + encodeURIComponent(row.name) + ':';
                    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await row.data.arrayBuffer()));
                    return { name: row.displayName, id: row.name,
                        sha: Array.from(bytes, value => value.toString(16).padStart(2, '0')).join(''),
                        position: localStorage.getItem(key + 'position'),
                        bookmarks: localStorage.getItem(key + 'bookmarks') };
                }));
                return { font: localStorage.getItem('p_fontSize'), books: books.sort((a, b) => a.name.localeCompare(b.name)) };
            } finally { db.close(); }
        });
    }
    async function waitStored(page) {
        for (let i = 0; i < 75; i++) {
            const state = await snapshot(page);
            if (state.books.length === 2 && state.books.every(book => book.bookmarks?.length > 2)) return state;
            await page.waitForTimeout(80);
        }
        throw Error('books and bookmark state never committed');
    }

    await setupBrowser();
    let home = browser.pages()[0];
    let page = await browser.newPage();
    await landing(home, root);
    await ready(home, root, a.build, true);
    await landing(page, reader);
    await ready(page, reader, a.build, true);
    const manifest = await page.request.get(reader + 'manifest.webmanifest');
    assert.equal(manifest.headers()['content-type'], 'application/manifest+json');
    assert.deepEqual([(await manifest.json()).scope, (await manifest.json()).start_url], ['./', './']);
    for (const path of ['', 'manifest.webmanifest', 'reader-sw.js', 'reader-sw-rollback.js', 'reader-offline-assets.json',
        'client/src/modules/database/db-worker.js']) {
        const response = await page.request.get(reader + path);
        assert.equal(response.status(), 200, path);
        assert.equal(response.headers()['cache-control'], 'public, max-age=0, must-revalidate', path);
    }
    const hashed = await page.request.get(reader + a.required.find(({ path }) => /^assets\/index-.*\.js$/.test(path)).path);
    assert.equal(hashed.headers()['cache-control'], 'public, max-age=31536000, immutable');
    await selectFile(page, 'offline-txt.txt');
    await page.locator('#content').getByText('离线纯文字的阅读测试。').waitFor();
    await saveBookmark(page);
    await shelf(page);
    await selectFile(page, 'offline-book.epub');
    await page.locator('#content').getByText('Offline section one').waitFor();
    await searchEpub(page);
    await saveBookmark(page);
    await shelf(page);
    await page.evaluate(() => localStorage.setItem('p_fontSize', '1.9em'));
    const original = await waitStored(page);
    for (const row of original.books) assert.equal(row.sha, sha(docs[row.name]));
    assert.ok(original.books.find(book => book.name.endsWith('.epub')).position.includes('two.xhtml'));
    console.log('Artifact manifest MIME/cache rules, root/subpath controllers, real file chooser, and persisted bookmarks passed');

    await browser.setOffline(true);
    await landing(page, reader);
    await ready(page, reader, a.build);
    await openBook(page, 'offline-txt.txt', '离线纯文字的阅读测试。');
    await shelf(page);
    await browser.close();
    browser = null;
    disconnected = true;

    // Launch a new browser process against the exact same temporary profile,
    // while every request to the static server fails.
    await setupBrowser(true);
    home = browser.pages()[0];
    page = await browser.newPage();
    await landing(home, root);
    await ready(home, root, a.build);
    await openBook(home, 'offline-txt.txt', '离线纯文字的阅读测试。');
    await shelf(home);
    await landing(page, reader);
    await ready(page, reader, a.build);
    await openBook(page, 'offline-book.epub', 'Offline section two');
    await page.locator('#reader-navigation').click();
    await page.locator('.epub-chapter-nav [data-epub-chapter="0"]').click();
    await page.locator('#content').getByText('Offline section one').waitFor();
    await searchEpub(page);
    await shelf(page);
    assert.deepEqual(await snapshot(page), original, 'real cold offline reopening must preserve text, anchors, bookmarks and settings');
    console.log('Disconnected then closed/relaunched persistent Chrome: root TXT and subpath EPUB still work, offline OpenCC and cross-chapter search verified');

    disconnected = false;
    await browser.setOffline(false);
    const peer = await browser.newPage();
    await landing(peer, reader);
    await ready(peer, reader, a.build);
    phase = 'broken';
    const update = page => page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration(location.href);
        if (!reg) throw Error('Expected an active registration');
        return reg.update().then(() => true, () => false);
    });
    await update(page);
    await page.locator('#reader-offline-status[data-offline-state="kept"]').waitFor({ state: 'attached', timeout: 25000 });
    assert.ok(failedReads >= 1);
    assert.equal(await htmlBuild(peer), a.build);
    const cacheNames = () => home.evaluate(() => caches.keys());
    async function until(label, predicate) {
        const deadline = Date.now() + 25000;
        let latest;
        while (Date.now() < deadline) {
            latest = await predicate();
            if (latest.ok) return latest;
            await home.waitForTimeout(120);
        }
        throw Error(label + ': ' + JSON.stringify(latest));
    }
    assert.ok((await cacheNames()).includes(prefix(reader) + a.build));
    assert.ok(!(await cacheNames()).includes(prefix(reader) + b.build), 'failed B cache must be gone');
    await browser.setOffline(true);
    await openBook(page, 'offline-txt.txt', '离线纯文字的阅读测试。');
    await shelf(page);
    await browser.setOffline(false);
    console.log('A still readable offline after missing B file; failed candidate cache removed');

    phase = 'b';
    await update(page);
    await page.locator('#reader-offline-status[data-offline-state="update"]').waitFor({ state: 'attached', timeout: 25000 });
    await landing(peer, reader);
    assert.equal(await htmlBuild(page), a.build);
    assert.equal(await htmlBuild(peer), a.build);
    assert.ok((await cacheNames()).includes(prefix(reader) + a.build));
    assert.ok((await cacheNames()).includes(prefix(reader) + b.build));
    await peer.close();
    assert.equal(await htmlBuild(page), a.build);
    assert.ok(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration(location.href)).waiting)));
    await page.close();
    await until('new reader build must activate only when both A clients are closed', async () => {
        const keys = await cacheNames();
        return { keys, ok: keys.includes(prefix(reader) + b.build) && !keys.includes(prefix(reader) + a.build) };
    });
    page = await browser.newPage();
    await landing(page, reader);
    await ready(page, reader, b.build);
    assert.deepEqual(await snapshot(page), original);
    console.log('Two A tabs stayed stable; only when both closed did B activate with data intact');

    const foreign = ['fixture:another-app', prefix(reader) + 'foreign'];
    await home.evaluate(async names => {
        for (const name of names) await (await caches.open(name)).put('/fixture-unrelated', new Response('preserve'));
    }, foreign);
    phase = 'retire';
    await update(page);
    await page.locator('#reader-offline-status[data-offline-state="update"]').waitFor({ state: 'attached', timeout: 25000 });
    assert.ok((await cacheNames()).includes(prefix(reader) + b.build));
    await page.close();
    const retiredTest = await until('only reader-scope registration and owned cache should disappear', async () => {
        const result = await home.evaluate(async () => ({
            scopes: (await navigator.serviceWorker.getRegistrations()).map(reg => ({
                scope: reg.scope, active: reg.active?.state, waiting: reg.waiting?.state,
            })),
            keys: await caches.keys(),
        }));
        return { ...result, ok: !result.scopes.some(reg => reg.scope === reader) && !result.keys.includes(prefix(reader) + b.build) };
    });
    const retired = retiredTest.keys;
    assert.ok(foreign.every(name => retired.includes(name)));
    assert.ok(retired.includes(prefix(root) + a.build), 'root application cache is a different scope');
    assert.ok(!retired.includes(prefix(reader) + b.build), 'retirement removes only reader-scope owned versions');

    page = await browser.newPage();
    await landing(page, reader);
    assert.equal(await page.locator('meta[name="reader-build"]').count(), 0);
    assert.deepEqual(await snapshot(page), original);
    await openBook(page, 'offline-book.epub', 'Offline section two');
    await shelf(page);
    await page.close();
    phase = 'b';
    page = await browser.newPage();
    await landing(page, reader);
    await ready(page, reader, b.build);
    assert.deepEqual(await snapshot(page), original);
    console.log(`Retirement → ${trueLegacy ? 'real previous static build' : 'no-worker legacy fixture'} → upgrade: original file checksums, position, bookmarks, setting and unrelated caches survived`);

    // Simulate ordinary cache eviction in this disposable profile. The page
    // stays usable online with exactly verified fallback bytes, but is not ready.
    await page.evaluate(async ({ cacheName, asset }) => {
        await (await caches.open(cacheName)).delete(asset);
        window.dispatchEvent(new Event('online'));
    }, { cacheName: prefix(reader) + b.build, asset: reader + 'help.json' });
    await page.locator('#reader-offline-status[data-offline-state="failed"]').waitFor({ state: 'attached' });
    assert.deepEqual(await snapshot(page), original);
    const asset = reader + 'help.json';
    const repair = () => page.evaluate(async url => {
        try { const r = await fetch(url, { cache: 'no-store' }); return r.ok; } catch { return false; }
    }, asset);
    staleHelp = true;
    assert.equal(await repair(), false, 'wrong build bytes must never fill the gap');
    staleHelp = false;
    assert.equal(await repair(), true, 'exact bytes can repair a missing entry');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await ready(page, reader, b.build);
    await browser.close(); browser = null;
    disconnected = true;
    await setupBrowser(true);
    page = await browser.newPage();
    await landing(page, reader);
    await ready(page, reader, b.build);
    assert.equal(await repair(), true, 'verified repair survived a full offline restart');
    assert.deepEqual(await snapshot(page), original);
    console.log('Eviction was visible; mismatched bytes rejected, verified asset repaired for an offline cold restart');
} finally {
    await browser?.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    // Only the unique test directory that mkdtemp created within the known
    // temporary parent is eligible for recursive cleanup.
    if (dirname(resolve(scratch)) === resolve(tmpdir()) && basename(scratch).startsWith('simplereader-pwa-')) {
        await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}
