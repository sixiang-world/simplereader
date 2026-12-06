import assert from "node:assert/strict";
import JSZip from "jszip";
import { withBrowserTest } from "./helpers/browser.mjs";

const xml = '<?xml version="1.0" encoding="UTF-16"?>';
const u16 = text => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(xml + text, "utf16le").swap16()]);
async function book(name, variant) {
    const zip = new JSZip();
    if (variant === "zip") {
        zip.file("README.txt", "A legitimate ZIP of documents. It is not an EPUB.");
    } else {
        const raster = variant === "raster", href = raster ? "page.png" : "page.xhtml";
        zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
        zip.file("META-INF/container.xml", u16('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'));
        if (variant !== "missing-package") {
            zip.file("OPS/book.opf", u16('<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" unique-identifier="id" version="3.0"><metadata><dc:identifier id="id">urn:reader:test</dc:identifier><dc:title>合成书</dc:title><dc:language>zh-CN</dc:language><meta property="rendition:layout">pre-paginated</meta></metadata><manifest><item id="page" href="' + href + '" media-type="' + (raster ? "image/png" : "application/xhtml+xml") + '"/></manifest><spine><itemref idref="page"/></spine></package>'));
        }
        if (variant !== "missing-spine") {
            zip.file("OPS/" + href, raster ? Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64")
                : u16('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>合成书</title><meta name="viewport" content="width=500,height=700"/></head><body><p>UTF-16BE 正文。<em>中间</em>末尾。</p></body></html>'));
        }
    }
    return { name, mimeType: "application/epub+zip", buffer: await zip.generateAsync({ type: "nodebuffer" }) };
}
const input = (name, content, mimeType = "text/plain") => ({ name, mimeType, buffer: Buffer.from(content) });
const broken = await Promise.all([book("renamed.zip.epub", "zip"), book("missing-package.epub", "missing-package"), book("missing-spine.epub", "missing-spine")]);
const proper = await book("proper-utf16.epub", "text"), raster = await book("raster-only.epub", "raster");
const txt = Array.from({ length: 300 }, (_, i) => "Reading fixture line " + String(i).padStart(4, "0")).join("\n");
const notices = page => page.locator("#notification-container");
const content = page => page.locator("#content");
const pick = async (page, files) => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator("#open-reader-files").click()]);
    await chooser.setFiles(files);
};
const drop = (page, { name, mimeType, buffer }) => page.evaluate(({ name, mimeType, bytes }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
    window.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    document.querySelector("#global-drop-overlay")
        .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
}, { name, mimeType, bytes: [...buffer] });
async function shelf(page) {
    return page.evaluate(async () => {
        const database = await new Promise((resolve, reject) => {
            const open = indexedDB.open("SimpleTextReader");
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
        });
        try {
            return await new Promise((resolve, reject) => {
                const get = database.transaction("bookfiles").objectStore("bookfiles").getAll();
                get.onsuccess = () => resolve(get.result.map(record => [record.displayName, record.is_epub]).sort());
                get.onerror = () => reject(get.error);
            });
        } finally { database.close(); }
    });
}
await withBrowserTest(async ({ browser, productionURL }) => {
    for (const layout of ["original", "whole", "chapter"]) {
        const context = await browser.newContext();
        try {
            const page = await context.newPage();
            const land = async () => {
                await page.goto(productionURL + "/reader/?auto_open_last_book=false&ui_language=en&epub_original_layout=" +
                    String(layout === "original") + "&epub_chapter_mode=" + String(layout === "chapter"));
                await page.locator(".dropzone-text-text").first().waitFor();
                const intro = page.locator(".changelog-popup");
                if (await intro.isVisible()) {
                    await intro.locator(".swal2-confirm").click();
                    await intro.waitFor({ state: "hidden" });
                }
            };
            await land();
            await pick(page, input("working.txt", txt));
            await content(page).getByText("Reading fixture line 0000", { exact: true }).waitFor();
            await page.keyboard.press("ArrowRight");
            await page.waitForFunction(() => !document.querySelector("#content").innerText.includes("Reading fixture line 0000"));
            const before = await content(page).innerText();
            for (const file of broken) {
                await drop(page, file);
                await notices(page).getByText(file.name, { exact: false }).first().waitFor();
                assert.match(await notices(page).innerText(), /Cannot read this EPUB file/);
                assert.equal(await content(page).innerText(), before, layout + " must retain the exact reading page");
                assert.ok(await content(page).isVisible());
                assert.deepEqual(await shelf(page), [["working.txt", false]]);
            }
            await drop(page, proper);
            const opened = layout === "original" ? page.frameLocator("iframe[data-epub-primary]") : content(page);
            await opened.getByText(/UTF-16BE 正文/).first().waitFor();
            // Ordinary text remains readable even with the wrong extension.
            await drop(page, input("actually-text.epub", "A plain text book mislabeled as EPUB.\nSecond synthetic line.", "application/epub+zip"));
            await content(page).getByText("Second synthetic line.", { exact: true }).waitFor();
            await land();
            await pick(page, [...broken, raster, input("new-valid.txt", "Import the healthy siblings.")]);
            await page.locator('[data-filename="raster-only.epub"]').waitFor({ state: "attached" });
            const message = await notices(page).innerText();
            for (const file of broken) assert.ok(message.includes(file.name), message);
            const expected = [["actually-text.epub", false], ["new-valid.txt", false], ["proper-utf16.epub", true], ["raster-only.epub", true], ["working.txt", false]];
            assert.deepEqual(await shelf(page), expected);
            await land();
            assert.deepEqual(await shelf(page), expected, "no bad book may reappear after reload");
            assert.equal(await page.locator('[data-filename="renamed.zip.epub"]').count(), 0);
            console.log("PASS EPUB validation respects " + layout + " layout and validates raw batch entries.");
        } finally { await context.close(); }
    }
});
