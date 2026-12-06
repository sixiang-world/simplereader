import assert from "node:assert/strict";
import JSZip from "jszip";
import { withBrowserTest } from "./helpers/browser.mjs";

const zip = new JSZip();
zip.file("mimetype", "application/epub+zip");
zip.file("META-INF/container.xml", '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>');
const chapters = ["start", "hidden", "destination", "end"];
zip.file("OPS/book.opf", '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Visible search</dc:title><dc:language>en</dc:language></metadata><manifest>' +
    chapters.map(c => `<item id="${c}" href="${c}.xhtml" media-type="application/xhtml+xml"/>`).join("") +
    '<item id="css" href="book.css" media-type="text/css"/></manifest><spine>' +
    chapters.map(c => `<itemref idref="${c}"/>`).join("") + '</spine></package>');
zip.file("OPS/book.css", ".not-displayed { display:none; } .invisible { visibility:hidden; }");
const junk = Array(55).fill("<p>Browser search content, ordinary.</p>").join("");
const look = (content) => '<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="book.css"/></head><body>' +
    content + '</body></html>';
zip.file("OPS/start.xhtml", look('<h2>Start</h2>' +
    '<p style="display:none">SAMEWORD</p><p class="invisible">SAMEWORD</p>' +
    junk + '<p>Another <span class="not-displayed">SAMEWORD</span> and a <span id="actual">SAMEWORD</span>.</p>'));
zip.file("OPS/hidden.xhtml", look('<h2>Invisible chapter</h2><p class="not-displayed">REMOTEWORD NEVERVISIBLE</p>' +
    '<p class="invisible">REMOTEWORD NEVERVISIBLE</p>'));
zip.file("OPS/destination.xhtml", look('<h2>Destination</h2><p class="invisible">REMOTEWORD</p>' + junk +
    '<p><span class="not-displayed">REMOTEWORD</span> <span id="remote">REMOTEWORD</span> <span style="visibility:hidden">REMOTEWORD</span></p>' +
    '<p class="not-displayed">REMOTEWORD</p>'));
zip.file("OPS/end.xhtml", look('<h2>End</h2><p style="visibility:hidden">NEVERVISIBLE</p>'));
const buffer = await zip.generateAsync({ type: "nodebuffer" });

await withBrowserTest(async ({ browser, productionURL }) => {
    for (const direction of ["next", "previous"]) {
        const page = await browser.newPage({ viewport: { width: 980, height: 670 } });
        page.setDefaultTimeout(12000);
        try {
            await page.goto(productionURL + "/?auto_open_last_book=false&epub_original_layout=true");
            await page.waitForFunction(() => document.querySelector("#dropzone-text")?.classList.contains("dropzone-text-text"));
            if (await page.locator(".changelog-popup").isVisible()) await page.keyboard.press("Escape");
            const chooser = page.waitForEvent("filechooser");
            await page.locator("#open-reader-files").click();
            await (await chooser).setFiles({ buffer, name: "search-visibility.epub", mimeType: "application/epub+zip" });
            const frame = page.locator('iframe[data-epub-primary]').first();
            await frame.waitFor();
            async function gotoEnd() {
                // Page forward by chapter without creating a history entry.
                for (const name of ['Invisible chapter', 'Destination', 'End']) {
                    await page.locator('#page-next').click();
                    await frame.contentFrame().getByRole('heading', { name, exact: true }).waitFor();
                }
            }
            if (direction === "previous") await gotoEnd();
            await page.locator("#reader-search-button").click();
            const dialog = page.locator("#searchDlg"), input = dialog.locator("input[type=text]");
            const forward = dialog.locator(".search-down"), backward = dialog.locator(".search-up");
            const launch = direction === "next" ? forward : backward;
            const getPosition = () => page.evaluate(() => Object.entries(localStorage).find(([key]) => key.endsWith(":position"))?.[1]);
            const before = await getPosition();
            await input.fill("NEVERVISIBLE");
            await launch.click();
            await dialog.getByRole("status").getByText(/No matches|没有匹配结果/).waitFor();
            assert.equal(await getPosition(), before, "hidden-only search must not save another location");
            await frame.contentFrame().getByRole("heading", { name: direction === "next" ? "Start" : "End", exact: true }).waitFor();
            assert.equal(await page.locator('#reader-jump-back').isVisible(), false, "rejected staging does not register a reading jump");
            const expect = id => page.waitForFunction(id => {
                const frame = document.querySelector("iframe[data-epub-primary]"), win = frame?.contentWindow;
                const hit = win?.CSS.highlights.get("easyreader-search-hit");
                if (!hit || hit.size !== 1) return false;
                const [range] = hit, r = range.getBoundingClientRect();
                return range.startContainer.parentElement.id === id && r.top >= -1 && r.bottom <= win.innerHeight + 1;
            }, id, { timeout: 6000 });
            if (direction === "next") {
                await input.fill("SAMEWORD");
                await forward.click();
                await expect("actual"); // skipped two separate hidden blocks and a hidden occurrence in the same passage
                await backward.click();
                await expect("actual"); // wraps around hidden occurrences in reverse
            }
            await input.fill("REMOTEWORD");
            await launch.click();
            await expect("remote"); // hidden-only candidate chapter must be discarded, not promoted
            await input.press("Escape");
            await page.locator('#reader-jump-back').click();
            if (direction === "next") await frame.contentFrame().getByRole("heading", { name: "Start", exact: true }).waitFor();
            else await frame.contentFrame().getByRole("heading", { name: "End", exact: true }).waitFor();
        } finally { await page.close(); }
    }
    console.log("Hidden search candidates skipped on first press: inline, stylesheet, within paragraph, whole chapter, both directions, unchanged history for hidden-only search");
});
