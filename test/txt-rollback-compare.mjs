// Manual: node test/txt-rollback-compare.mjs <previous-built-dist> [current-built-dist]
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import { launchBrowser } from './helpers/browser.mjs';

if (!process.argv[2]) throw new Error('Pass the previous production dist folder');
const oldDist = resolve(process.argv[2]);
const newDist = resolve(process.argv[3] || 'dist');
const html = [await readFile(resolve(oldDist, 'index.html')), await readFile(resolve(newDist, 'index.html'))];
assert.notDeepEqual(html[0], html[1], 'compare two distinct builds');
let root = oldDist;
const mime = { '.html':'text/html', '.js':'text/javascript', '.json':'application/json', '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2' };
const server = createServer(async (req, res) => {
    const dir = root;
    try {
        const pathname = new URL(req.url, 'http://localhost').pathname;
        const file = resolve(dir, '.' + (pathname === '/' ? '/index.html' : pathname));
        if (!file.startsWith(dir + sep)) throw Error('outside snapshot');
        const bytes = await readFile(file);
        res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(bytes);
    } catch { res.writeHead(404); res.end(); }
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const url = `http://127.0.0.1:${server.address().port}/`;
let browser;
const filename = 'rollback-position.txt';
const text = Array.from({ length: 12 }, (_, chapter) => [
    `第${chapter + 1}章 回退章节 ${chapter + 1}`, '',
    ...Array.from({ length: 51 }, (_, line) => `这里是第${chapter + 1}章段落 ${line}。这里只放用于验证的合成文本。`)
]).flat().join('\n');

try {
    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 900, height: 650 } });
    page.setDefaultTimeout(12000);
    async function boot(dist, query = '') {
        root = dist;
        if (page.url().startsWith(url)) await page.evaluate(() => localStorage.removeItem('STR-Filename'));
        await page.goto(url + query);
        await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
        const changelog = page.locator('.changelog-popup');
        if (await changelog.isVisible()) { await page.keyboard.press('Escape'); await changelog.waitFor({ state: 'hidden' }); }
    }
    async function read() {
        return page.evaluate(async ({ book, line }) => {
            const db = await new Promise((resolve, reject) => {
                const request = indexedDB.open('SimpleTextReader');
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            const select = store => new Promise((resolve, reject) => {
                const req = db.transaction(store).objectStore(store).get(book);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            try {
                const [raw, cache] = await Promise.all([select('bookfiles'), select('bookProcessed')]);
                const node = document.getElementById('line' + line);
                const prefix = 'simplereader:book:' + encodeURIComponent(book) + ':';
                const checksum = await crypto.subtle.digest('SHA-256', await raw.data.arrayBuffer());
                return { checksum: Array.from(new Uint8Array(checksum)).join(','), anchored: cache.file_content_chunks?.some(chunk => chunk?.sourcePosition),
                    title: node?.textContent.trim(), y: node?.getBoundingClientRect().top, paginated: raw.pageBreakOnTitle,
                    position: localStorage.getItem(prefix + 'position'), line: localStorage.getItem(prefix + 'line') };
            } finally { db.close(); }
        }, { book, line });
    }
    async function reopen() {
        await page.locator(`.bookshelf [data-book-id="${book}"] .cover-container`).click();
        await page.locator('#content').waitFor();
    }
    async function check(matcher) {
        for (let count = 0; count < 120; count++) {
            const state = await read();
            if (matcher(state)) return state;
            await page.waitForTimeout(75);
        }
        throw Error('State did not settle: ' + JSON.stringify(await read()));
    }

    // First import on the user's actual path in the previous build.
    await boot(oldDist);
    await page.evaluate(({ text, filename }) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([text], filename, { type: 'text/plain' }));
        document.getElementById('global-drop-overlay').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    }, { text, filename });
    await page.locator('#content').waitFor();
    const toc = page.locator('#toc-list span').filter({ hasText: '回退章节 7' }).first();
    const id = await toc.getAttribute('id');
    const line = Number(id.replace(/^span/, ''));
    assert.ok(line > 0);
    await toc.click();
    const book = await page.evaluate(() => Object.keys(localStorage)
        .filter(key => /^simplereader:book:.+:line$/.test(key))
        .map(key => decodeURIComponent(key.slice('simplereader:book:'.length, -':line'.length)))[0]);
    assert.match(book, /^book:/);
    const old = await check(state => state.line === String(line) && state.title?.includes('回退章节 7'));
    const oldBytes = old.checksum;
    const oldTitle = old.title;
    assert.equal(old.position, null);
    assert.equal(old.anchored, false);
    console.log('Old build: imported original, saved an actual TOC location');

    await boot(newDist);
    await reopen();
    const newer = await check(state => state.anchored && state.position && state.title === oldTitle);
    assert.equal(newer.checksum, oldBytes);
    assert.equal(newer.line, old.line);
    const savedPosition = newer.position;
    assert.ok(newer.y < 160 && newer.y >= -10);
    console.log('New build: same original, migrated location and returned to its title');

    await boot(oldDist, '?no-pagebreak-on-title&always-process');
    await reopen();
    const rolledBack = await check(state => state.paginated === false && !state.anchored && state.title === oldTitle);
    assert.equal(rolledBack.checksum, oldBytes);
    assert.equal(rolledBack.position, savedPosition);
    assert.equal(rolledBack.line, old.line);
    console.log('Old build again: forced cache rewrite, same original, old line, anchor was not deleted');

    await boot(newDist, '?no-pagebreak-on-title');
    await reopen();
    const again = await check(state => state.anchored && state.title === oldTitle);
    assert.equal(again.checksum, oldBytes);
    assert.equal(again.position, savedPosition);
    assert.equal(again.line, old.line);
    assert.ok(again.y < 160 && again.y >= -10);
    console.log('New build again: rebuilt missing anchors and resumed on the same title; all four builds used one origin/profile');
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
