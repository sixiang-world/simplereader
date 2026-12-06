import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import { withBrowserTest } from "./helpers/browser.mjs";

async function book(fontVariant = "advancing") {
    const zip = new JSZip();
    zip.file("mimetype", "application/epub+zip");
    zip.file("META-INF/container.xml", '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>');
    const chapters = ["horizontal", "vertical"];
    const embeddedFont = fontVariant !== "system";
    if (embeddedFont)
        zip.file("OPS/glyphs.ttf", await readFile(new URL(`./fixtures/vertical-search-${fontVariant}.ttf`, import.meta.url)));
    zip.file("OPS/book.opf", '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Hit geometry</dc:title><dc:language>en</dc:language></metadata><manifest>' +
        chapters.map(c => `<item id="${c}" href="${c}.xhtml" media-type="application/xhtml+xml"/>`).join("") +
        (embeddedFont ? '<item id="glyphs" href="glyphs.ttf" media-type="font/ttf"/>' : "") +
        '</manifest><spine>' + chapters.map(c => `<itemref idref="${c}"/>`).join("") + '</spine></package>');
    for (const chapter of chapters) {
        const vertical = chapter === "vertical";
        const line = vertical ? "本書の短い文。" : "Filler text for the long paragraph.";
        const block = Array.from({ length: 200 }, (_, i) => {
            if (i === 80 || i === 165) return `<span id="hit-${i}">${vertical ? "縦" : "North"}<em>${vertical ? "書" : "star"}</em></span>`;
            return line;
        }).join("<br/>");
        const css = vertical
            ? (embeddedFont
                ? '@font-face{font-family:ReaderQAGlyphs;src:url("glyphs.ttf") format("truetype")} html{writing-mode:vertical-rl} body{font:20px/1.4 ReaderQAGlyphs,serif}'
                : 'html{writing-mode:vertical-rl} body{font:20px/1.4 serif}')
            : 'body{font:20px/1.4 serif}';
        zip.file("OPS/" + chapter + ".xhtml", '<html xmlns="http://www.w3.org/1999/xhtml"><head><style>' + css + '</style></head><body><h2>Heading</h2><p id="selection">Keep this selection</p><p id="long">' + block + '</p></body></html>');
    }
    return zip.generateAsync({ type: "nodebuffer" });
}

await withBrowserTest(async ({ browser, productionURL }) => {
    // Independent of runner fonts, cover normal and zero vertical advances;
    // then repeat the original fixture with the host's font fallback.
    for (const variant of ["advancing", "zero", "system"]) {
        const fontKind = variant === "system" ? null : variant === "zero";
        const page = await browser.newPage({ viewport: { width: 980, height: 670 } });
        try {
            await page.addInitScript(() => {
                const evidence = window.__verticalEvidence = [];
                const workerSend = Worker.prototype.postMessage;
                Worker.prototype.postMessage = function (message, ...rest) {
                    if (message?.pattern === "縦書" && Array.isArray(message.lines)) {
                        evidence.push({ worker: message.lines.map(line => [line.lineNumber, line.text.includes("縦書"), line.text.slice(0, 12)]) });
                        this.addEventListener("message", e => evidence.push({ answer: e.data }), { once: true });
                    }
                    return workerSend.call(this, message, ...rest);
                };
                document.addEventListener("load", ({ target: f }) => {
                    if (!f.matches?.("#content [data-staging] iframe[data-epub-original]")) return;
                    const w = f.contentWindow, d = f.contentDocument, target = d?.getElementById("hit-165");
                    if (target?.textContent !== "縦書") return;
                    const host = f.closest(".epub-publication-stage");
                    const r = d.createRange(); r.selectNodeContents(target);
                    evidence.push({
                        staging: true,
                        hostOpacity: getComputedStyle(host).opacity,
                        hostInert: host.inert,
                        hostVisibility: getComputedStyle(f).visibility,
                        documentVisibility: d.visibilityState,
                        frame: [w.innerWidth, w.innerHeight],
                        writingMode: w.getComputedStyle(d.documentElement).writingMode,
                        hitVisibility: w.getComputedStyle(target).visibility,
                        hitDisplay: w.getComputedStyle(target).display,
                        rects: [...r.getClientRects()].map(rect => rect.toJSON()),
                    });
                }, true);
            });
            await page.goto(productionURL + "/reader/?auto_open_last_book=false&epub_original_layout=true");
            await page.waitForFunction(() => document.querySelector("#dropzone-text")?.classList.contains("dropzone-text-text"));
            await page.evaluate(() => window.fetchVersionDataPromise);
            const changelog = page.locator(".changelog-popup");
            if (await changelog.isVisible()) await changelog.locator(".swal2-confirm").click();
            await changelog.waitFor({ state: "hidden" });
            const chooser = page.waitForEvent("filechooser");
            await page.locator("#open-reader-files").click();
            await (await chooser).setFiles({ buffer: await book(variant), name: "occurrence.epub", mimeType: "application/epub+zip" });
            const frame = page.locator("iframe[data-epub-primary]").first();
            const dlg = page.locator("#searchDlg");
            const input = dlg.locator("input[type=text]");
            const forward = dlg.locator(".search-down"), backward = dlg.locator(".search-up");
            await frame.waitFor();
            await page.locator("#reader-search-button").click();
            await input.fill("Northstar");
            await frame.evaluate(f => {
                const doc = f.contentDocument, range = doc.createRange();
                range.selectNodeContents(doc.getElementById("selection"));
                f.contentWindow.getSelection().addRange(range);
            });
            // Read the actual glyph boxes inside the publication's own viewport.
            // A DOM Selection or a correctly selected paragraph is not sufficient.
            async function expectHit(id, text) {
                await page.waitForFunction(({ id, text, zeroAdvance }) => {
                    const f = document.querySelector("iframe[data-epub-primary]");
                    const w = f?.contentWindow, hit = w?.CSS.highlights.get("easyreader-search-hit");
                    const marker = w?.document.querySelector("[data-search-hit-overlay] span");
                    return hit && Array.from(hit, r => r.toString()).join("") === text && [...hit].every(range => {
                        const r = range.getBoundingClientRect();
                        return range.startContainer.parentElement.closest("[id]").id === id &&
                            r.width > 0 && (zeroAdvance === null || (r.height === 0) === zeroAdvance) &&
                            (r.height > 0 || marker?.getBoundingClientRect().height >= 2) &&
                            r.top >= -1 && r.bottom <= w.innerHeight + 1 && r.left >= -1 && r.right <= w.innerWidth + 1;
                    });
                }, { id, text, zeroAdvance: text === "縦書" ? fontKind : false }, { timeout: 5500 }).catch(async error => {
                    // CI can distinguish the wrong hit, no hit, and glyphs outside
                    // the viewport instead of reporting the same generic timeout.
                    const actual = await page.evaluate(() => {
                        const active = document.querySelector("#content [data-epub-primary]")?.contentWindow;
                        const hit = active?.CSS.highlights.get("easyreader-search-hit");
                        const rects = [...(hit ?? [])].map(range => {
                            const { left, top, right, bottom } = range.getBoundingClientRect();
                            return { text: range.toString(), id: range.startContainer.parentElement.closest("[id]")?.id, left, top, right, bottom };
                        });
                        return {
                            status: document.querySelector(".search-status")?.dataset.searchLabel,
                            staging: Boolean(document.querySelector("#content [data-staging]")),
                            docWritingMode: active?.getComputedStyle(active.document.documentElement).writingMode,
                            scroll: active && [active.scrollX, active.scrollY],
                            viewport: active && [active.innerWidth, active.innerHeight],
                            rects,
                            evidence: window.__verticalEvidence,
                            userAgent: navigator.userAgent,
                        };
                    }).catch(() => null);
                    throw new Error(`Expected visible search hit ${id} (${text}); last state: ${JSON.stringify(actual)}`, { cause: error });
                });
            }
            await forward.click();
            await expectHit("hit-80", "Northstar");
            await forward.click();
            await expectHit("hit-165", "Northstar");
            assert.match(await dlg.getByRole("status").textContent(), /2\/2/);
            await backward.click();
            await expectHit("hit-80", "Northstar");
            assert.equal(await frame.evaluate(f => f.contentWindow.getSelection().toString()), "Keep this selection");
            await input.fill("縦書");
            await backward.click(); // Reverse search from another chapter must choose its last match.
            await expectHit("hit-165", "縦書");
            const staging = await page.evaluate(() => window.__verticalEvidence.find(e => e.staging));
            assert.equal(staging?.hostOpacity, "0", "candidate remains unpainted while measuring text");
            assert.equal(staging.hostInert, true, "candidate cannot receive focus before publication");
            assert.equal(staging.hitVisibility, "visible", "only author styles determine visibility inside the hidden stage");
            assert.ok(staging.rects.some(r => r.width > 0 && (fontKind === null || (r.height === 0) === fontKind)), "staged text has measurable columns even without glyph advance");
            if (fontKind !== null)
                assert.ok(await frame.evaluate(f => [...f.contentDocument.fonts].some(face => face.family === "ReaderQAGlyphs" && face.status === "loaded")), "the book's test font must really be loaded");
            const x1 = await frame.evaluate(f => f.contentDocument.scrollingElement.scrollLeft);
            await backward.click();
            await expectHit("hit-80", "縦書");
            const x2 = await frame.evaluate(f => f.contentDocument.scrollingElement.scrollLeft);
            assert.ok(Math.abs(x1 - x2) > 600, "column navigation moved horizontally, not to the top of the block");
            await input.press("Enter");
            await expectHit("hit-165", "縦書");
            await input.press("Shift+Enter");
            await expectHit("hit-80", "縦書");
            await input.press("Escape");
            assert.equal(await frame.evaluate(f => f.contentWindow.CSS.highlights.has("easyreader-search-hit")), false);
            assert.equal(await frame.contentFrame().locator("[data-search-hit-overlay]").count(), 0);
            console.log(`Original-layout ${variant} glyphs: 200-line paragraph, split inline nodes, repeated next/previous, cross-chapter reverse, vertical-rl, selection retained`);
        } finally { await page.close(); }
    }
});
