import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import JSZip from 'jszip';
import { launchBrowser, launchBrowserProfile } from './helpers/browser.mjs';
import { matchingRules } from './helpers/edgeone.mjs';

// Native Windows file associations and OS permission prompts require a separate
// Explorer smoke test. The following mocks only the OS-to-browser delivery API;
// app, rendered output, File objects, workers, IndexedDB, and SW cache are real.
const dist = resolve(import.meta.dirname, '../dist');
const scratch = await mkdtemp(join(tmpdir(), 'simplereader-file-launch-'));
const profile = join(scratch, 'chromium');
const previewManifest = JSON.parse(await readFile(join(dist, 'manifest.webmanifest'), 'utf8'));
const edgeone = JSON.parse(await readFile(join(dist, 'edgeone.json'), 'utf8'));
assert.equal(previewManifest.scope, './');
assert.equal(previewManifest.start_url, './');
assert.equal(previewManifest.id, './');
assert.deepEqual(previewManifest.file_handlers, [
    { action: './?open-file=1', accept: { 'application/epub+zip': ['.epub'] } },
]);
assert.deepEqual(previewManifest.launch_handler, { client_mode: 'focus-existing' });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript',
    '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
let disconnected = false;
let rejectedOriginRequests = 0;
const serverWrites = [];
const server = createServer(async (req, res) => {
    try {
        if (disconnected) { rejectedOriginRequests++; req.socket.destroy(); return; }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            serverWrites.push({ method: req.method, url: req.url });
            res.writeHead(405); res.end(); return;
        }
        let pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        if (pathname.startsWith('/reader/')) pathname = pathname.slice('/reader'.length);
        const target = resolve(dist, '.' + (pathname === '/' ? '/index.html' : pathname));
        if (!target.startsWith(dist + sep)) throw new Error('outside app');
        const overrides = Object.fromEntries(matchingRules(edgeone, pathname).flatMap(rule =>
            rule.headers.map(({ key, value }) => [key.toLowerCase(), value])));
        res.writeHead(200, { 'content-type': mime[extname(target)] || 'application/octet-stream',
            'cache-control': 'public, max-age=31536000', ...overrides });
        res.end(await readFile(target));
    } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
});

const fixtureNames = {
    manual: 'Manual seed.epub', cold: '测试 启动 章节.EPUB', a: 'Launch queue A.epub', b: 'Launch queue B.epub',
    batch1: 'Batch as shelf A.epub', batch2: '批量 同读.epub', protected: 'Preserve chapter after bad launch.epub',
    slow: 'Slow file losing to manual picker.epub', manualWins: 'Manual selection priority.epub',
    publisher: 'New offline publisher edition.epub', blank: 'Blank first EPUB chapter.epub', privateRead: 'Anonymous in-flight read.epub', newOffline: 'New unseen offline 书.epub',
};
const files = {};
for (const [key, name] of Object.entries(fixtureNames)) {
    const zip = new JSZip();
    zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="QA/book.opf"/></rootfiles></container>');
    zip.file('QA/book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata>' +
      '<dc:title>Launch test ' + key + '</dc:title><dc:language>en</dc:language></metadata><manifest>' +
      '<item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>' +
      (key === 'publisher' ? '<item id="aux" href="note.xhtml" media-type="application/xhtml+xml"/>' : '') +
      '</manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>');
    const marker = 'Launch reader sentinel ' + key;
    zip.file('QA/one.xhtml', key === 'blank' ? '<html><body>  </body></html>' :
        '<html><body><h2>Start chapter</h2><p>' + marker + '</p>' +
        (key === 'publisher' ? '<a href="note.xhtml#note">Publisher note</a>' : '') + '</body></html>');
    if (key === 'publisher') zip.file('QA/note.xhtml','<html><body><aside id="note">A reference outside the spine</aside></body></html>');
    zip.file('QA/two.xhtml', '<html><body><h2>Final chapter</h2><p>End launch fixture ' + key + '</p></body></html>');
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    const filePath = join(scratch, name);
    await writeFile(filePath, bytes);
    files[key] = { name, marker, hash: sha(bytes), bytes, filePath, mimeType: 'application/epub+zip' };
}
const payload = (f, extra = {}) => ({ name: f.name, bytes: [...f.bytes], type: f.mimeType, ...extra });
const malformed = { name: 'bad source.epub', type: 'application/epub+zip', bytes: [...Buffer.from('PKinvalid epub')] };

/** Inject exactly the launchQueue surface and file handles a browser delivers. */
async function inject(context, { initial = [], api = true, capture = [], prefSeed = true } = {}) {
    await context.addInitScript(({ initial, api, capture, prefSeed }) => {
        if (prefSeed && !localStorage.launchTestLang) {
            // This suite inspects the two comfort implementations and their conversion/cache lifecycle.
            // Publisher layout has its own isolated-frame regression cases.
            localStorage.setItem('epub_original_layout', 'false');
            localStorage.setItem('launchTestLang', '1');
            localStorage.setItem('UILang', 'en');
            localStorage.setItem('ui_language', 'en');
            localStorage.setItem('respectUserLangSetting', 'true');
        }
        window.readerLaunchSmoke = { requested: [], seen: [], releases: {}, workerReads: [], notices: [] };
        const trace = window.readerLaunchSmoke;
        new MutationObserver(() => {
            const text = document.querySelector('#content')?.textContent ?? '';
            for (const mark of capture) if (text.includes(mark) && !trace.seen.includes(mark)) trace.seen.push(mark);
            for (const n of document.querySelectorAll('.custom-notification-text')) {
                const label = n.textContent;
                if (label && !trace.notices.includes(label)) trace.notices.push(label);
            }
        }).observe(document, { subtree: true, childList: true, characterData: true });
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (data, ...others) {
            if (data?.path && data?.format) trace.workerReads.push(data.path);
            if (data?.path === trace.holdWorkerPath && data?.format) {
                trace.holdWorkerPath = null;
                trace.releaseWorker = () => post.call(this, data, ...others);
                return;
            }
            return post.call(this, data, ...others);
        };
        if (!api) {
            Object.defineProperty(window, 'launchQueue', { configurable: true, value: undefined });
            return;
        }
        const queued = [];
        let consume;
        trace.emit = entries => {
            const params = { files: entries.map(item => ({
                kind: item.kind ?? 'file',
                name: item.name,
                async getFile() {
                    trace.requested.push(item.name);
                    if (item.wait) await new Promise(resolve => { trace.releases[item.name] = resolve; });
                    if (item.deny) throw new DOMException('permission denied (launch smoke)', 'NotAllowedError');
                    return new File([Uint8Array.from(item.bytes ?? [])], item.name, { type: item.type });
                },
            })) };
            if (consume) consume(params);
            else queued.push(params);
        };
        Object.defineProperty(window, 'launchQueue', { configurable: true, value: {
            setConsumer(callback) {
                consume = callback;
                trace.consumer = true;
                for (const pending of queued.splice(0)) queueMicrotask(() => callback(pending));
            },
        } });
        for (const entries of initial) trace.emit(entries);
    }, { initial, api, capture, prefSeed });
}

async function boot(page, url) {
    page.setDefaultTimeout(17000);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    // Cold-launch processing can open a book before the landing text appears.
    await page.locator('#setting-btn').waitFor({ state: 'attached' });
    const log = page.locator('.changelog-popup');
    if (await log.waitFor({ state: 'visible', timeout: 1600 }).then(() => true, () => false)) {
        await log.locator('.swal2-confirm').click();
        await log.waitFor({ state: 'hidden' });
    }
}
const text = (page, f) => page.locator('#content').getByText(f.marker, { exact: true }).first();
async function body(page, f) {
    await text(page, f).waitFor();
    assert.equal(await text(page, f).isVisible(), true);
}
async function ready(page, scope) {
    await page.locator('#reader-offline-status[data-offline-state="ready"]').waitFor({ state: 'attached', timeout: 25000 });
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL), scope + 'reader-sw.js');
}
async function choose(page, f) {
    const pick = page.waitForEvent('filechooser');
    await page.locator('#open-reader-files').click();
    await (await pick).setFiles(f.filePath);
}
async function chapterMode(page, bool) {
    await page.locator('#setting-btn').click();
    await page.locator('#setting-tab-reader').click();
    const checkbox = page.locator('#setting_epub_chapter_mode');
    if (bool !== await checkbox.isChecked()) await checkbox.locator('..').locator('.switch__gfx').click();
    assert.equal(await checkbox.isChecked(), bool);
    await page.waitForFunction(value => (localStorage.getItem('epub_chapter_mode') === 'true') === value, bool);
    await page.locator('#settings-close').click();
}
const emit = (p, args) => p.evaluate(args => window.readerLaunchSmoke.emit(args), args);
const trace = p => p.evaluate(() => ({ seen: window.readerLaunchSmoke.seen, worker: window.readerLaunchSmoke.workerReads }));
async function rows(page) {
    return page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const i = indexedDB.open('SimpleTextReader');
            i.onsuccess = () => resolve(i.result); i.onerror = () => reject(i.error);
        });
        try {
            const rows = await new Promise((resolve, reject) => {
                const g = db.transaction('bookfiles').objectStore('bookfiles').getAll();
                g.onsuccess = () => resolve(g.result); g.onerror = () => reject(g.error);
            });
            return await Promise.all(rows.map(async x => {
                const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await x.data.arrayBuffer()));
                return { name: x.displayName, sha: [...bytes].map(b => b.toString(16).padStart(2, '0')).join('') };
            }));
        } finally { db.close(); }
    });
}

let browser, persistent;
const writeRequests = [];
const externalRequests = [];
const pageErrors = [];
function guard(page, base) {
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', req => {
        if (!['GET', 'HEAD'].includes(req.method())) writeRequests.push([req.method(), req.url()]);
        if (/^https?:/i.test(req.url()) && !req.url().startsWith(base)) externalRequests.push(req.url());
    });
}
try {
    await new Promise((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes); });
    const base = 'http://127.0.0.1:' + server.address().port + '/';
    const sub = base + 'reader/';
    for (const scope of [base, sub]) {
        const action = new URL(previewManifest.file_handlers[0].action, scope + 'manifest.webmanifest');
        assert.equal(action.href, scope + '?open-file=1');
        const response = await fetch(scope + 'manifest.webmanifest');
        assert.equal(response.headers.get('content-type'), 'application/manifest+json');
        assert.equal((await response.json()).file_handlers[0].action, './?open-file=1');
    }
    browser = await launchBrowser();
    const fallback = await browser.newContext({ locale: 'en-US' });
    await inject(fallback, { api: false });
    const fallbackPage = await fallback.newPage();
    guard(fallbackPage, base);
    await boot(fallbackPage, base);
    await choose(fallbackPage, files.manual);
    await body(fallbackPage, files.manual);
    assert.equal((await rows(fallbackPage)).find(x => x.name === files.manual.name)?.sha, files.manual.hash);
    await fallback.close();
    await browser.close(); browser = undefined;
    console.log('PASS manifest app action (root/subpath + MIME) and manual EPUB picker without launchQueue');

    // Install real Service Worker and make one existing book the normal-icon resume target.
    const cap = Object.values(files).map(f => f.marker);
    const launch = async (initial = []) => {
        const c = await launchBrowserProfile(profile, { locale: 'en-US', viewport: { width: 1024, height: 768 } });
        await inject(c, { initial, capture: cap });
        return c;
    };
    persistent = await launch();
    let p = persistent.pages()[0] ?? await persistent.newPage();
    guard(p, base);
    await boot(p, sub); await ready(p, sub);
    await choose(p, files.manual); await body(p, files.manual);
    await persistent.close(); persistent = undefined;

    // Opening the PWA by icon, not by file association, still resumes prior reading.
    persistent = await launch();
    p = persistent.pages()[0] ?? await persistent.newPage(); guard(p, base);
    await boot(p, sub); await body(p, files.manual);
    await chapterMode(p, true);
    await persistent.close(); persistent = undefined;
    console.log('PASS normal icon boot resumes prior book and chapter preference is user-configurable');

    // Marker-only fallback cannot block waiting forever for an OS handle.
    persistent = await launch();
    p = persistent.pages()[0] ?? await persistent.newPage(); guard(p, base);
    await boot(p, sub + '?open-file=1&ui_language=en');
    await p.locator('#open-reader-files').waitFor({state: 'visible'});
    assert.equal(new URL(p.url()).searchParams.has('open-file'), false);
    assert.equal(new URL(p.url()).searchParams.get('ui_language'), 'en');
    assert.equal((await trace(p)).seen.includes(files.manual.marker), false);
    await persistent.close(); persistent = undefined;
    console.log('PASS marker-only cold fallback returns to the chooser without waiting for an OS handle');

    // Cold association: install queues a synthetic handle before module initialization.
    // Uppercase extension, Unicode and spaces exercise real file-name handling.
    persistent = await launch([[payload(files.cold, { type: 'application/octet-stream' })]]);
    p = persistent.pages()[0] ?? await persistent.newPage(); guard(p, base);
    await boot(p, sub + '?open-file=1'); await body(p, files.cold);
    await p.waitForFunction(() => window.readerLaunchSmoke.workerReads.includes('QA/one.xhtml'));
    const cold = await trace(p);
    assert.equal(cold.seen.includes(files.manual.marker), false, 'file open did not flash previous book');
    assert.equal(cold.worker.includes('QA/two.xhtml'), false, 'cold launch respected chapter-only preference');
    assert.equal((await rows(p)).find(x => x.name === files.cold.name)?.sha, files.cold.hash);
    await p.locator('#reader-bookmarks summary').waitFor();
    console.log('PASS cold queued file opens without last-book flash, with exactly original bytes and chapter loading');

    // Two rapid launches must serialize, even if later getFile is immediately available.
    await chapterMode(p, false);
    await emit(p, [payload(files.a, { wait: true })]);
    await p.waitForFunction(name => Boolean(window.readerLaunchSmoke.releases[name]), files.a.name);
    await emit(p, [payload(files.b)]);
    assert(await text(p, files.cold).isVisible(), 'current health retained while first file handle is pending');
    await p.evaluate(name => window.readerLaunchSmoke.releases[name](), files.a.name);
    await body(p, files.b);
    const hot = await trace(p);
    assert(hot.seen.indexOf(files.a.marker) >= 0 && hot.seen.indexOf(files.a.marker) < hot.seen.indexOf(files.b.marker), 'actual visible ordered openings');
    assert.deepEqual(hot.worker, cold.worker, 'hot launch in whole-book mode did not use the chapter worker');
    console.log('PASS hot events open FIFO and whole-book preference is applied to next launches');

    await emit(p, [payload(files.batch1), payload(files.batch2)]);
    await p.waitForFunction(async names => {
        const db = await new Promise(resolve => { const open = indexedDB.open('SimpleTextReader'); open.onsuccess = () => resolve(open.result); });
        try {
            const all = await new Promise(resolve => { const r = db.transaction('bookfiles').objectStore('bookfiles').getAll(); r.onsuccess = () => resolve(r.result); });
            return names.every(name => all.some(row => row.displayName === name));
        } finally { db.close(); }
    }, [files.batch1.name, files.batch2.name]);
    assert(await text(p, files.b).isVisible(), 'multi-file launch is additive, no view steal');
    console.log('PASS one batch with two EPUBs remains on current book and stores both originals');

    await emit(p, [{ name: files.a.name, deny: true }]);
    await p.waitForFunction(() => window.readerLaunchSmoke.notices.some(s => /could not read a file from the system/i.test(s)));
    assert(await text(p, files.b).isVisible(), 'failed permission does not replace active book');
    await emit(p, [malformed]);
    await p.waitForFunction(() => window.readerLaunchSmoke.notices.some(s => /could not open EPUB/i.test(s)));
    assert(await text(p, files.b).isVisible(), 'bad archive does not replace active book');
    await chapterMode(p, true);
    await emit(p, [payload(files.protected)]);
    await body(p, files.protected);
    await p.locator('#reader-bookmarks summary').waitFor({state: 'attached'}).catch(async error => {
        const detail = await p.evaluate(() => ({
            preference: localStorage.getItem('epub_chapter_mode'), chapter: document.getElementById('content')?.dataset.epubChapter,
            reads: window.readerLaunchSmoke.workerReads, notices: window.readerLaunchSmoke.notices,
        }));
        console.error('Missing navigation before denied launch:', detail);
        throw error;
    });
    await p.evaluate(() => { window.readerLaunchSmoke.notices.length = 0; });
    await emit(p, [{ ...malformed, name: 'bad chapter replacement.epub' }]);
    await p.waitForFunction(() => window.readerLaunchSmoke.notices.some(s => /bad chapter replacement/.test(s)));
    assert(await text(p, files.protected).isVisible(), 'bad archive while chapter mode keeps active book');
    assert.equal(await p.locator('#reader-bookmarks summary').count(), 1, 'denied launch must not clear reader navigation');
    await p.locator('#reader-bookmarks summary').click();
    const second = p.locator('.epub-chapter-nav [data-epub-chapter="1"]');
    await second.click();
    await p.locator('#content').getByText('End launch fixture protected',{exact:true}).first().waitFor();
    const originals = await rows(p);
    assert.equal(originals.some(r => r.name === malformed.name || r.name === 'bad chapter replacement.epub'), false, 'failed launch did not store corrupt original');
    for (const key of ['manual', 'cold', 'a', 'b', 'batch1', 'batch2', 'protected']) {
        assert.equal(originals.find(r => r.name === files[key].name)?.sha, files[key].hash);
    }
    console.log('PASS rejected handle and malformed file report and retain open book; later valid handle works, chapter navigation remains usable and no corrupt original is saved');
    // A human choosing another book while getFile is waiting outranks the stale OS event.
    await emit(p, [payload(files.slow, { wait: true })]);
    await p.waitForFunction(name => Boolean(window.readerLaunchSmoke.releases[name]), files.slow.name);
    await p.locator('#bookshelf-btn').click();
    await choose(p, files.manualWins);
    await body(p, files.manualWins);
    await p.evaluate(name => window.readerLaunchSmoke.releases[name](), files.slow.name);
    // A later rejected handle acts as a deterministic queue barrier, not a sleep.
    await emit(p, [{ name: 'queue barrier.epub', deny: true }]);
    await p.waitForFunction(() => window.readerLaunchSmoke.notices.some(s => s.includes('queue barrier.epub')));
    assert(await text(p, files.manualWins).isVisible());
    assert.equal((await rows(p)).some(r => r.name === files.slow.name), false);
    console.log('PASS newer manual selection supersedes a delayed system getFile without storing it');

    // A valid but blank first spine document is an ordinary EPUB, not corruption.
    await emit(p, [payload(files.blank)]);
    await p.waitForFunction(() => document.title.includes('Launch test blank') &&
        document.getElementById('content').dataset.epubChapter === '0');
    await p.locator('#reader-bookmarks summary').click();
    await p.locator('.epub-chapter-nav [data-epub-chapter="1"]').click();
    await p.locator('#content').getByText('End launch fixture blank', { exact: true }).first().waitFor();
    console.log('PASS valid blank first chapter launches and can navigate to the readable second chapter');

    // Switch to anonymous while the real archive Worker is preparing the EPUB.
    const history = page => page.evaluate(() => Object.entries(localStorage)
        .filter(([key]) => key.startsWith('simplereader:book:')).sort());
    await p.evaluate(() => { window.readerLaunchSmoke.holdWorkerPath = 'QA/one.xhtml'; });
    await emit(p, [payload(files.privateRead)]);
    await p.waitForFunction(() => Boolean(window.readerLaunchSmoke.releaseWorker));
    await p.locator('#setting-btn').click(); await p.locator('#setting-tab-general').click();
    const anonymous = p.locator('#setting_anonymous_mode');
    await anonymous.locator('..').locator('.switch__gfx').click();
    assert.equal(await anonymous.isChecked(), true);
    await p.waitForFunction(() => localStorage.getItem('anonymous_mode') === 'true');
    await p.locator('#settings-close').click();
    const priorHistory = await history(p);
    await p.evaluate(() => window.readerLaunchSmoke.releaseWorker());
    await body(p, files.privateRead);
    await emit(p, [{ name: 'privacy barrier.epub', deny: true }]);
    await p.waitForFunction(() => window.readerLaunchSmoke.notices.some(s => s.includes('privacy barrier.epub')));
    assert.equal((await rows(p)).some(r => r.name === files.privateRead.name), false);
    assert.deepEqual(await history(p), priorHistory, 'anonymous launch must not write reading history/progress');
    await p.locator('#setting-btn').click(); await p.locator('#setting-tab-general').click();
    await anonymous.locator('..').locator('.switch__gfx').click();
    await p.waitForFunction(() => localStorage.getItem('anonymous_mode') === 'false');
    await p.locator('#settings-close').click();
    console.log('PASS enabling anonymous mode during preflight prevents persisting EPUB or reading history');
    await persistent.close(); persistent = undefined;

    // The origin is now unreachable (every socket is dropped) AND the browser has exited.
    // Deliver a never-before-opened synthetic EPUB with the official action URL.
    disconnected = true;
    await assert.rejects(fetch(sub + '?open-file=1', { cache: 'no-store' }));
    persistent = await launch([[payload(files.newOffline)]]);
    p = persistent.pages()[0] ?? await persistent.newPage(); guard(p, base);
    await boot(p, sub + '?open-file=1'); await ready(p, sub); await body(p, files.newOffline);
    assert.equal((await rows(p)).find(x => x.name === files.newOffline.name)?.sha, files.newOffline.hash);
    // A cold launch of publisher layout must work without seeing any of its lazy
    // modules online, use the same file-action URL, and preserve the visible document
    // if a later system launch fails. This exercises real SW-cached JS and a real iframe.
    await persistent.close(); persistent=undefined;
    persistent = await launch([[payload(files.publisher)]]);
    p = persistent.pages()[0] ?? await persistent.newPage(); guard(p,base);
    await boot(p,sub+'?open-file=1&epub_original_layout=true'); await ready(p,sub);
    const publisher = p.frameLocator('#content iframe[data-epub-primary], #content iframe[data-epub-original]:only-child').first();
    await publisher.getByText(files.publisher.marker,{exact:true}).waitFor();
    assert.equal((await rows(p)).find(x=>x.name===files.publisher.name)?.sha,files.publisher.hash);
    await publisher.getByText('Publisher note').click();
    const note = p.locator('dialog.epub-reference-dialog');
    await note.frameLocator('iframe').getByText('A reference outside the spine').waitFor();
    await note.getByRole('button').click();
    await emit(p,[{...malformed,name:'bad publisher replacement.epub'}]);
    await p.waitForFunction(()=>window.readerLaunchSmoke.notices.some(s=>s.includes('bad publisher replacement.epub')));
    assert(await publisher.getByText(files.publisher.marker,{exact:true}).isVisible());
    await p.locator('#reader-bookmarks summary').click();
    await p.locator('.epub-chapter-nav [data-epub-chapter="1"]').click();
    await publisher.getByText('End launch fixture publisher',{exact:true}).waitFor();
    console.log('PASS cold offline publisher EPUB system launch, off-spine note and return, malformed replacement retained a working reader');
    assert(rejectedOriginRequests > 0);
    for (const f of Object.values(files)) assert.equal(sha(await readFile(f.filePath)), f.hash);
    assert.deepEqual(serverWrites, []);
    assert.deepEqual(writeRequests, []);
    assert.deepEqual(externalRequests, []);
    assert.deepEqual(pageErrors, []);
    console.log('PASS cold offline via actual SW opened a new file; original bytes untouched, no API or outbound requests');
} finally {
    await persistent?.close();
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await rm(scratch, { recursive: true, force: true });
}
