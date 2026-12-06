import assert from "node:assert/strict";
import { withBrowserTest } from "./helpers/browser.mjs";

await withBrowserTest(async ({ browser, productionURL }) => {
    const context = await browser.newContext({ viewport: { width: 420, height: 460 }, locale: "en-US" });
    try {
        const page = await context.newPage();
        await page.goto(productionURL + "/?ui_language=en&auto_open_last_book=false");
        await page.waitForFunction(() => document.querySelector("#dropzone-text")?.classList.contains("dropzone-text-text"));
        await page.evaluate(() => window.Swal.close());
        const [chooser] = await Promise.all([
            page.waitForEvent("filechooser"), page.locator("#open-reader-files").click(),
        ]);
        await chooser.setFiles(Array.from({ length: 7 }, (_, i) => ({
            name: "Synthetic focus scroll book " + i + ".txt",
            mimeType: "text/plain",
            buffer: Buffer.from(Array.from({ length: i + 4 }, (_, j) => "Quality test book " + i + " line " + j + ".").join("\n")),
        })));
        await page.waitForFunction(() => document.querySelectorAll(".bookshelf .book").length === 7);
        const card = page.locator(".bookshelf .book").nth(2);
        const opener = card.locator(".bookinfo-menu-btn");
        const list = page.locator(".booklist");
        const panel = page.locator(".bookinfo-menu");

        // Put the trigger in the middle of a real scrollable list. The small
        // scroll caused during Enter is delivered after the native click, just
        // like an asynchronous focus-scroll event following a rapid Tab/Enter.
        await opener.evaluate(button => {
            const list = button.closest(".booklist");
            const edge = list.getBoundingClientRect();
            const anchor = button.getBoundingClientRect();
            list.scrollTop += (anchor.top + anchor.height / 2) - (edge.top + edge.height / 2);
        });
        await card.locator(".delete-btn").evaluate(button => button.focus({ preventScroll: true }));
        await page.keyboard.press("Tab");
        assert.ok(await opener.evaluate(button => document.activeElement === button), "Tab reached the disclosure");
        await opener.evaluate(button => {
            const list = button.closest(".booklist");
            window.qaPendingShelfScroll = new Promise(resolve => {
                button.addEventListener("keydown", event => {
                    if (event.key !== "Enter") return;
                    const before = list.scrollTop;
                    const inserted = new MutationObserver(() => {
                        if (!button.getAttribute("aria-controls")) return;
                        inserted.disconnect();
                        list.scrollTop += 16;
                        list.addEventListener("scroll", () => resolve([before, list.scrollTop]), { once: true });
                    });
                    inserted.observe(button, { attributes: true, attributeFilter: ["aria-controls"] });
                }, { once: true });
            });
        });
        await page.keyboard.press("Enter");
        const [before, after] = await page.evaluate(() => Promise.race([
            window.qaPendingShelfScroll,
            new Promise((_, reject) => setTimeout(() => reject(Error("The focused shelf did not actually scroll")), 5000)),
        ]));
        assert.ok(after > before, "the shelf really scrolled after Enter opened the panel");
        assert.equal(await opener.getAttribute("aria-expanded"), "true", "a pending focus scroll must not immediately dismiss details");
        assert.ok(await panel.isVisible(), "a still-visible anchor keeps the details visible");

        const currentPanel = await panel.boundingBox();
        assert.ok(currentPanel && currentPanel.x >= 7 && currentPanel.x + currentPanel.width <= 413);
        await page.keyboard.press("Tab");
        assert.ok(await panel.evaluate(el => document.activeElement === el), "details receive normal keyboard focus");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        assert.ok(await opener.evaluate(button => document.activeElement === button), "Escape returns focus");

        // An intentional wheel scroll outside the panel keeps the shelf usable
        // and dismisses details once their trigger has left the visible list.
        await page.keyboard.press("Enter");
        await panel.waitFor();
        await page.keyboard.press("Tab");
        const point = await list.evaluate(el => {
            const bounds = el.closest(".bookshelf").getBoundingClientRect();
            for (const x of [bounds.left + 6, bounds.right - 6]) {
                for (const y of [bounds.top + 20, bounds.bottom - 16]) {
                    const target = document.elementFromPoint(x, y);
                    if (target?.closest(".bookshelf") && !target.closest(".bookinfo-menu")) return {x, y};
                }
            }
            return null;
        });
        assert.ok(point, "wheel is aimed at the shelf, outside the details");
        const beforeWheel = await list.evaluate(el => el.scrollTop);
        await page.mouse.move(point.x, point.y);
        await page.mouse.wheel(0, 4000);
        await panel.waitFor({ state: "detached" });
        const afterWheel = await list.evaluate(el => el.scrollTop);
        assert.ok(afterWheel > beforeWheel + 100, "closing does not scroll the shelf back to the old book");
        assert.equal(await opener.getAttribute("aria-expanded"), "false");
        assert.equal(await opener.getAttribute("aria-controls"), null);
        assert.ok(await opener.evaluate(button => document.activeElement === button), "scroll-close of a focused panel avoids losing focus");
        assert.equal(await page.locator(".bookshelf .book").count(), 7);
        console.log("Bookshelf focus scroll: rapid Tab/Enter stays open; intentional wheel leaving the opener closes without scrolling back");
    } finally {
        await context.close();
    }
});
