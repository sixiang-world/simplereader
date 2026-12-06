import assert from "node:assert/strict";
import JSZip from "jszip";

const chapters = [1, 2, 3];
const paragraphsPerChapter = 180;
const order = Array.from({ length: paragraphsPerChapter }, (_, i) => i + 1);
const body = (chapter, line) => `Anchor-${chapter}-${line} ` + "The lighthouse flashes twice in the mist. ".repeat(5);
const txt = chapters.map(chapter => [`Chapter ${chapter}`, ...order.map(line => body(chapter, line))].join("\n")).join("\n\n");
const zip = new JSZip();
zip.file("mimetype", "application/epub+zip");
zip.file("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');
zip.file("book.opf", '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Whole EPUB fixture</dc:title><dc:language>en</dc:language></metadata><manifest>' +
    chapters.map(chapter => `<item id="c${chapter}" href="c${chapter}.xhtml" media-type="application/xhtml+xml"/>`).join("") +
    "</manifest><spine>" + chapters.map(chapter => `<itemref idref="c${chapter}"/>`).join("") + "</spine></package>");
for (const chapter of chapters) {
    zip.file(`c${chapter}.xhtml`, '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Test</title></head><body>' +
        `<h1>Chapter ${chapter}</h1>` + order.map(line => `<p>${body(chapter, line)}</p>`).join("") + "</body></html>");
}
const epub = await zip.generateAsync({ type: "nodebuffer" });
const fixture = [
    { name: "Whole TXT fixture.txt", mimeType: "text/plain", buffer: Buffer.from(txt) },
    { name: "Whole EPUB fixture.epub", mimeType: "application/epub+zip", buffer: epub }
];

async function debugState(page) {
    return await page.evaluate(async () => {
        const { VARS } = await import("/client/src/config/index.js");
        const { readBookProgress } = await import("/client/src/core/book-progress.js");
        const content = document.getElementById("content");
        const viewport = content.getBoundingClientRect();
        const visible = [...content.children].filter(el => {
            const rect = el.getBoundingClientRect();
            return rect.bottom > viewport.top + 1 && rect.top < viewport.bottom - 1;
        }).map(el => el.textContent.match(/Anchor-\d+-\d+/)?.[0]).filter(Boolean);
        return { chapterMode: !!VARS.EPUB_SESSION, pages: VARS.TOTAL_PAGES, page: VARS.CURRENT_PAGE,
            target: Number(readBookProgress(VARS.BOOK_ID, "line")), visible, top: content.scrollTop,
            progress: document.getElementById("progress-bar").valueAsNumber };
    });
}

async function ratio(page, expected) {
    const track = page.getByRole("slider", { name: "Whole-book progress" });
    const { x, y, width, height } = await track.boundingBox();
    // Browser native sliders reserve thumb width at either end; ten pixels is
    // within rounding tolerance in both the desktop and phone tracks.
    await page.mouse.click(x + 9 + (width - 18) * expected / 100, y + height / 2);
    await page.waitForFunction(value => Math.abs(Number(document.getElementById("progress-bar").value) - value) <= 2, expected);
    // The native value can change before the application lands on the chosen line.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const state = await debugState(page);
    assert.ok(Math.abs(state.progress - expected) <= 2, JSON.stringify({ expected, ...state }));
    return state;
}

export async function assertReaderFullProgress({ browser, baseURL }) {
    for (const file of fixture) {
        const page = await browser.newPage({ locale: "en-US", hasTouch: true, viewport: { width: 1366, height: 860 } });
        page.setDefaultTimeout(12000);
        await page.addInitScript(() => {
            if (!sessionStorage.alreadyInitialized) {
                localStorage.setItem("epub_chapter_mode", "false");
                localStorage.setItem("respectUserLangSetting", "true");
                localStorage.setItem("ui_language", "en");
                sessionStorage.alreadyInitialized = "1";
            }
        });
        await page.goto(baseURL);
        await page.waitForFunction(() => document.querySelector("#dropzone-text")?.classList.contains("dropzone-text-text"));
        const dialog = page.locator(".changelog-popup");
        if (await dialog.isVisible()) {
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
        }
        const chooser = page.waitForEvent("filechooser");
        await page.locator("#open-reader-files").click();
        await (await chooser).setFiles(file);
        await page.locator("#content p").first().waitFor();
        const track = page.getByRole("slider", { name: "Whole-book progress" });
        assert.ok((await debugState(page)).pages >= 6);
        assert.equal((await debugState(page)).chapterMode, false);
        await track.press("End");
        const end = await debugState(page);
        assert.equal(end.progress, 100);
        assert.equal(end.page, end.pages);
        assert.ok(end.visible.includes(`Anchor-3-${paragraphsPerChapter}`), JSON.stringify(end));
        await track.press("Home");
        assert.equal((await debugState(page)).progress, 0);
        for (const goal of [10, 50, 90]) {
            const hit = await ratio(page, goal);
            assert.ok(hit.visible.some(line => line.startsWith(`Anchor-${Math.ceil(goal / 34)}-`)), JSON.stringify(hit));
        }
        const desktop = await track.boundingBox();
        const y = desktop.y + desktop.height / 2;
        await page.mouse.move(desktop.x + 9 + (desktop.width - 18) * 0.9, y);
        await page.mouse.down();
        await page.mouse.move(desktop.x + desktop.width * 0.1, y, { steps: 10 });
        await page.mouse.up();
        await page.waitForFunction(() => Number(document.getElementById("progress-bar").value) < 15);
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        const dragged = await debugState(page);
        assert.ok(dragged.progress < 15 && dragged.visible.some(value => value.startsWith("Anchor-1-")), JSON.stringify(dragged));
        await ratio(page, 90);
        await page.reload();
        await track.waitFor();
        await page.waitForFunction(() => Number(document.getElementById("progress-bar").value) > 85);
        assert.ok((await debugState(page)).visible.some(value => value.startsWith("Anchor-3-")));
        for (const [width, height] of [[1024,768], [683,430], [390,844], [320,568]]) {
            await page.setViewportSize({ width, height });
            await track.waitFor();
            // Wait for the ResizeObserver to move the same control out of a newly
            // narrowed sidebar before testing its actual hit target.
            await page.waitForFunction(viewHeight => {
                const bounds = document.getElementById("progress-bar").getBoundingClientRect();
                return bounds.width > 80 && bounds.height >= 44 && bounds.x >= 0 && bounds.bottom <= viewHeight;
            }, height);
            const at = await ratio(page, 90);
            assert.ok(at.visible.some(value => value.startsWith("Anchor-3-")));
        }
        await page.setViewportSize({ width: 390, height: 844 });
        const touchTrack = await track.boundingBox();
        await page.touchscreen.tap(touchTrack.x + touchTrack.width * 0.12, touchTrack.y + touchTrack.height / 2);
        await page.waitForFunction(() => Number(document.getElementById("progress-bar").value) < 15);
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        const touch = await debugState(page);
        assert.ok(touch.progress < 15 && touch.visible.some(value => value.startsWith("Anchor-1-")), JSON.stringify(touch));
        const gear = page.getByRole("button", { name: "Settings" });
        await gear.click();
        await page.getByRole("button", { name: "Color Theme" }).click();
        for (const mode of ["Day", "Night"]) {
            for (const key of ["Theme", "Font", "Background"]) {
                await page.getByRole("textbox", { name: `${mode} theme · ${key} Color` }).waitFor();
            }
        }
        await page.getByRole("button", { name: "Reset", exact: true }).waitFor();
        await page.keyboard.press("Escape");
        assert.equal(await gear.evaluate(el => document.activeElement === el), true);
        console.log(`${file.name}: ${end.pages} pages; End/Home, click/drag/touch, 10/50/90%, resume, four widths and theme/focus passed`);
        await page.close();
    }
}
