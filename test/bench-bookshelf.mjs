/**
 * Local same-machine A/B. Usage: CHROMIUM_EXECUTABLE_PATH=/path/to/chrome
 * node test/bench-bookshelf.mjs /path/to/baseline /path/to/candidate
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createServer } from "vite";
import { launchBrowser } from "./helpers/browser.mjs";
import JSZip from "jszip";

const roots = process.argv.slice(2);
if (roots.length !== 2) throw Error("Pass baseline and candidate checkout paths");
const archive = new JSZip();
archive.file("mimetype", "application/epub+zip");
archive.file("META-INF/container.xml", '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');
archive.file("book.opf", '<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Synthetic bench</dc:title><dc:language>en</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>');
archive.file("chapter.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Fixture</title></head><body><h1>Bench text</h1><p>Data for rendering a synthetic shelf fixture</p></body></html>');
const epubBytes = Array.from(await archive.generateAsync({ type: "uint8array" }));
const samples = Number(process.env.SHELF_BENCH_SAMPLES ?? 8);
const summarize = numbers => {
    const n = [...numbers].sort((a, b) => a - b);
    return { median: Math.round(n[Math.ceil(n.length / 2) - 1]), p95: Math.round(n[Math.ceil(0.95 * n.length) - 1]), raw: numbers.map(Math.round) };
};
const browser = await launchBrowser();
const servers = [];
const results = {};
try {
    for (const dir of roots) {
        const root = resolve(dir);
        const server = await createServer({ root, cacheDir: resolve(root, "tmp/.vite-bench-cache"), logLevel: "silent", server: { host: "127.0.0.1", port: 0 } });
        await server.listen();
        servers.push(server);
    }
    for (const count of [500, 2000]) {
        for (const [index, version] of ["baseline", "candidate"].entries()) {
            const context = await browser.newContext({ locale: "en-US", viewport: { width: 1366, height: 860 } });
            const page = await context.newPage();
            page.setDefaultTimeout(20000);
            const host = servers[index].httpServer.address();
            await page.goto(`http://127.0.0.1:${host.port}`);
            await page.waitForFunction(async () => (await import("/client/src/modules/bookshelf/bookshelf.js")).bookshelf.enabled);
            const dialog = page.locator(".changelog-popup");
            if (await dialog.isVisible()) {
                await page.keyboard.press("Escape");
                await dialog.waitFor({ state: "hidden" });
            }
            const result = await page.evaluate(async ({ total, runs, epub }) => {
                const { bookshelf } = await import("/client/src/modules/bookshelf/bookshelf.js");
                const { CONST_DB } = await import("/client/src/config/index.js");
                const db = await new Promise((resolveDb, reject) => {
                    const request = indexedDB.open(CONST_DB.DB_NAME);
                    request.onsuccess = () => resolveDb(request.result);
                    request.onerror = () => reject(request.error);
                });
                const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                await new Promise((done, reject) => {
                    const tx = db.transaction(CONST_DB.DB_STORES[0].name, "readwrite");
                    const store = tx.objectStore(CONST_DB.DB_STORES[0].name);
                    for (let i = 0; i < total; i++) {
                        const isEastern = i % 2 === 0;
                        const isEpub = i % 3 === 0;
                        const displayName = (isEastern ? "中文书" : "English volume") + " " + String(i % (total - 1)).padStart(4, "0") + (isEpub ? ".epub" : ".txt");
                        const data = new File([isEpub ? Uint8Array.from(epub) : "Synthetic TXT, no personal data.\n"], displayName,
                            { type: isEpub ? "application/epub+zip" : "text/plain" });
                        store.put({ name: "bench-" + i, data, displayName, isEastern, encoding: "utf-8", isFromLocal: true, processed: false, is_epub: isEpub });
                    }
                    tx.oncomplete = done;
                    tx.onerror = () => reject(tx.error);
                });
                db.close();
                const first = performance.now();
                await bookshelf.refreshBookList(true, true, true);
                await frame();
                const firstRender = performance.now() - first;
                const list = document.querySelector(".bookshelf .booklist");
                const rows = () => [...list.children].map(el => el.dataset.bookId);
                const rowOrder = rows();
                const soft = [], filters = [];
                let filteredTotal, lastOrder;
                for (let i = 0; i < runs; i++) {
                    let at = performance.now();
                    await bookshelf.refreshBookList(false, true, false);
                    await frame();
                    soft.push(performance.now() - at);
                    const buttons = document.querySelectorAll(".booklist-filter-btn");
                    at = performance.now();
                    buttons[1].click(); // Language category two; identical DOM position/criteria on both versions.
                    await frame();
                    filters.push(performance.now() - at);
                    filteredTotal = [...list.children].filter(el => getComputedStyle(el).display !== "none").length;
                    buttons[0].click();
                    await frame();
                }
                lastOrder = rows();
                return { firstRender, soft, filters, total: lastOrder.length, filteredTotal, consistent: JSON.stringify(lastOrder) === JSON.stringify(rowOrder), order: lastOrder };
            }, { total: count, runs: samples, epub: epubBytes });
            assert.equal(result.total, count);
            assert.equal(result.filteredTotal, count / 2);
            assert.equal(result.consistent, true);
            if (index === 0) results[count] = result.order;
            else assert.deepEqual(result.order, results[count], "sorting and duplicate names unchanged");
            console.log(JSON.stringify({ version, count, browser: browser.version(), firstRender: Math.round(result.firstRender),
                softRefreshMs: summarize(result.soft), filterMs: summarize(result.filters), filteredTotal: result.filteredTotal }));
            await context.close();
        }
    }
} finally {
    await browser.close();
    for (const server of servers) await server.close();
}
