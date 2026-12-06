import assert from "node:assert/strict";

const names = ["A-responsive-shelf.txt", "Z-responsive-shelf.txt"];
const books = names.map(name => ({
    name, mimeType: "text/plain",
    buffer: Buffer.from("Chapter 1\n\nThis is a readable synthetic bookshelf resize fixture.\n"),
}));

export async function assertBookshelfTextScale({ browser, baseURL }) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: "en-US" });
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(7000);
        await page.goto(baseURL + "?ui_language=en&auto_open_last_book=false");
        await page.waitForFunction(() => document.querySelector("#dropzone-text")?.classList.contains("dropzone-text-text"));
        if (await page.locator(".changelog-popup").isVisible()) await page.keyboard.press("Escape");
        const shelf = page.locator(".bookshelf");
        assert.equal(await shelf.isVisible(), false, "an empty shelf stays hidden");
        const [chooser] = await Promise.all([
            page.waitForEvent("filechooser"),
            page.locator("#open-reader-files").click(),
        ]);
        await chooser.setFiles(books);
        const card = shelf.locator(`.book[data-filename="${names[0]}"]`);
        const cover = card.locator(".cover-container");
        const info = card.locator(".bookinfo-menu-btn");
        await cover.waitFor();
        const verifyLayout = async () => {
            const geometry = await shelf.evaluate(root => {
                const list = root.querySelector(".booklist");
                const listRect = list.getBoundingClientRect();
                const cards = [...list.children];
                const actual = cards.map(book => {
                    const card = book.getBoundingClientRect();
                    const cover = book.querySelector(".cover-container").getBoundingClientRect();
                    return [card.width, cover.width, card.left - listRect.left, listRect.right - card.right];
                });
                return {
                    show: getComputedStyle(root).display,
                    font: getComputedStyle(document.documentElement).fontSize,
                    count: cards.length,
                    names: cards.map(el => el.dataset.filename),
                    actual,
                    client: list.clientWidth,
                    scroll: list.scrollWidth,
                };
            });
            assert.notEqual(geometry.show, "none", JSON.stringify(geometry));
            assert.deepEqual(geometry.names, names);
            assert.ok(geometry.scroll <= geometry.client + 1 && geometry.actual.every(
                ([cardWidth, coverWidth, left, right]) => cardWidth > 100 && Math.abs(cardWidth - coverWidth) < 1 && left >= -1 && right >= -1
            ), JSON.stringify(geometry));
            return geometry;
        };
        const desktop = await verifyLayout();
        assert.equal(desktop.actual[0][0], 192, "default desktop card keeps its original width");
        await cover.focus();
        for (const [width, height] of [[320, 568], [390, 671]]) {
            await page.setViewportSize({ width, height });
            const normal = await verifyLayout();
            assert.equal(normal.actual[0][0], 192, "normal mobile card keeps its original width");
            await page.evaluate(() => { document.documentElement.style.fontSize = "26px"; });
            // Resizing used to compute zero columns and permanently hide the populated shelf.
            await page.setViewportSize({ width, height: height + 2 });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const large = await verifyLayout();
            assert.equal(large.font, "26px");
            assert.ok(large.actual[0][0] > normal.actual[0][0], "cards still grow with the user's text setting");
            assert.ok(await cover.evaluate(el => document.activeElement === el), "resizing must preserve focus");
            await page.evaluate(() => { document.documentElement.style.fontSize = "16px"; });
            await page.setViewportSize({ width, height });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const restored = await verifyLayout();
            assert.deepEqual(restored.actual.map(card => card.slice(0, 2)), normal.actual.map(card => card.slice(0, 2)), "resetting text size restores cards without reload");
            console.log(`Bookshelf ${width}px: two books 16→26→16px; card ${normal.actual[0][0]}→${large.actual[0][0]}→${restored.actual[0][0]}px; order, bounds and focus preserved`);
        }
        await info.focus();
        await page.keyboard.press("Enter");
        await page.locator(".bookinfo-menu").waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".bookinfo-menu").waitFor({ state: "detached" });
        assert.ok(await info.evaluate(el => document.activeElement === el), "details still dismiss and restore focus");
        await cover.focus();
        await page.keyboard.press("Enter");
        await page.locator("#content").getByText(/readable synthetic bookshelf resize fixture/i).waitFor();
        await page.setViewportSize({ width: 320, height: 565 });
        assert.equal(await shelf.isVisible(), false, "resizing in a book does not reveal the shelf");
        await page.locator("#bookshelf-btn").click();
        await cover.waitFor();
        assert.equal((await verifyLayout()).count, 2);
    } finally {
        await context.close();
    }
}
