import assert from "node:assert/strict";

const filename = "Long-Novel-" + "forest-road-town-".repeat(12) + "TAIL-VERIFY.txt";
const books = [filename, "Other-book.txt"].map(name => ({
    name, mimeType: "text/plain",
    buffer: Buffer.from("Chapter one\n\nThis fixture was synthesized for interactive book information.\n"),
}));

export async function assertBookInfoViewport({ browser, baseURL, touch = false }) {
    const context = await browser.newContext({ viewport: { width: touch ? 390 : 1280, height: 650 }, hasTouch: touch });
    try {
        const page = await context.newPage();
        await page.goto(baseURL + "?ui_language=en&auto_open_last_book=false");
        await page.waitForFunction(() => document.querySelector("#dropzone-text")?.classList.contains("dropzone-text-text"));
        if (await page.locator(".changelog-popup").isVisible()) await page.keyboard.press("Escape");
        const openFiles = page.locator("#open-reader-files");
        const [chooser] = await Promise.all([page.waitForEvent("filechooser"), touch ? openFiles.tap() : openFiles.click()]);
        await chooser.setFiles(books);
        const card = page.locator(`.book[data-filename="${filename}"]`);
        const trigger = card.locator(".bookinfo-menu-btn");
        await trigger.waitFor();

        const panel = page.getByRole("region", { name: new RegExp(filename.slice(0, 18)) });
        const fits = async () => {
            await panel.waitFor();
            const viewport = page.viewportSize();
            await page.waitForFunction(({w,h}) => {
                const r = document.querySelector(".bookinfo-menu")?.getBoundingClientRect();
                return r && r.left >= 7 && r.right <= w - 7 && r.top >= 7 && r.bottom <= h - 7;
            }, { w: viewport.width, h: viewport.height });
            const id = await panel.getAttribute("id");
            assert.equal(await trigger.getAttribute("aria-controls"), id);
            assert.equal(await trigger.getAttribute("aria-expanded"), "true");
        };
        if (touch) {
            await trigger.tap();
            await fits();
            await panel.getByRole("button", { name: "Close", exact: true }).tap();
            await panel.waitFor({ state: "detached" });
            assert.ok(await trigger.evaluate(el => document.activeElement === el));
            return;
        }
        await trigger.focus();
        await page.keyboard.press("Enter");
        await fits();
        await page.setViewportSize({ width: 320, height: 430 });
        await fits();

        // Larger user text and a short viewport require real scrolling rather than clipping.
        await panel.evaluate(menu => {
            for (const row of menu.querySelectorAll(".bookinfo-menu_item")) row.style.fontSize = "26px";
        });
        await page.setViewportSize({ width: 320, height: 410 });
        await fits();
        await page.keyboard.press("Tab");
        // Linux Firefox can omit buttons from sequential tab order by OS preference;
        // the disclosure's scroll region still has to be the next Tab stop.
        assert.ok(await panel.evaluate(el => document.activeElement === el), "Tab reaches the named scroll region");
        const value = panel.locator(".bookinfo-menu-item-info_filename");
        assert.equal(await value.textContent(), filename);
        assert.ok(await panel.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth === el.clientWidth));
        await page.keyboard.press("End");
        // Validate the end of the actual filename, not only scrollTop or DOM text.
        await page.waitForFunction(expected => {
            const menu = document.querySelector(".bookinfo-menu");
            const value = menu?.querySelector(".bookinfo-menu-item-info_filename")?.firstChild;
            if (!value || !value.textContent.endsWith(expected) || menu.scrollTop < 10) return false;
            const range = document.createRange();
            range.setStart(value, value.length - expected.length);
            range.setEnd(value, value.length);
            const visible = menu.getBoundingClientRect();
            const header = menu.querySelector(".bookinfo-menu-actions").getBoundingClientRect();
            return [...range.getClientRects()].every(rect =>
                rect.top >= header.bottom && rect.bottom <= visible.bottom && rect.left >= visible.left && rect.right <= visible.right);
        }, "TAIL-VERIFY.txt");

        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        assert.equal(await trigger.getAttribute("aria-expanded"), "false");
        assert.equal(await trigger.getAttribute("aria-controls"), null);
        assert.ok(await trigger.evaluate(el => document.activeElement === el), "Esc returns focus to the disclosure button");
        console.log("Bookshelf details: desktop and 320px bounds, enlarged text, Tab→End reveals full filename, Esc returns focus");
    } finally {
        await context.close();
    }
}
