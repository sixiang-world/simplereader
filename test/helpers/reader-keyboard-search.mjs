import assert from "node:assert/strict";

const text = Array.from({ length: 3 }, (_, ch) =>
    [`Chapter ${ch + 1}`, ...Array.from({ length: 160 }, (_, line) =>
        `Line ${ch + 1}-${line}: ${"The lighthouse beams across the coast. ".repeat(5)}` +
        (line === 146 ? "indigo-key indigo-key" : ""))].join("\n"),
).join("\n\n");

export async function openKeyboardFixture(browser, url, viewport = { width: 1366, height: 860 }) {
    const page = await browser.newPage({ viewport, locale: "en-US" });
    page.setDefaultTimeout(9000);
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector("#dropzone-text")?.classList.contains("dropzone-text-text"));
    await page.evaluate(() => window.fetchVersionDataPromise);
    const changelog = page.locator(".changelog-popup");
    if (await changelog.isVisible()) await changelog.getByRole("button").last().click();
    await changelog.waitFor({ state: "hidden" });
    const chooser = page.waitForEvent("filechooser");
    await page.locator("#open-reader-files").click();
    await (await chooser).setFiles({ name: "Keyboard testing fixture.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
    await page.locator("#content p").first().waitFor();
    return page;
}

export const focused = locator => locator.evaluate(el => document.activeElement === el);

export async function assertReaderKeyboardSearch({ browser, baseURL, productionURL = baseURL }) {
    const page = await openKeyboardFixture(browser, productionURL);
    const gear = page.getByRole("button", { name: "Settings" });
    const closeSettings = page.locator("#settings-close");
    const slider = page.getByRole("slider", { name: "Whole-book progress" });
    const navigation = page.locator("#pagination a.page.active");
    const currentPage = () => navigation.innerText();
    const openSettings = async () => {
        await gear.press("Enter");
        await closeSettings.waitFor();
        await page.waitForFunction(() => document.activeElement.closest("#settings-menu"));
        // Settings ignores dismissal during the frame that opens it.
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    };
    try {
        assert.equal(await currentPage(), "1");
        await openSettings();
        await page.keyboard.press("ArrowRight");
        assert.equal(await currentPage(), "1", "dialog button must not page behind the modal");
        await page.keyboard.press("Escape");
        await closeSettings.waitFor({ state: "hidden" });
        assert.equal(await focused(gear), true);
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(() => document.querySelector("#pagination a.page.active")?.textContent === "2");
        await slider.press("Home");
        await slider.press("ArrowRight");
        assert.equal(await currentPage(), "1", "arrow on the slider seeks, but does not turn a page");
        assert.ok(Number(await slider.inputValue()) > 0);

        await page.setViewportSize({ width: 320, height: 568 });
        const searchButton = page.getByRole("button", { name: "Search book" });
        await searchButton.press("Enter");
        const search = page.getByRole("search", { name: "Search book" });
        const input = search.getByRole("textbox", { name: "Search term" });
        const back = search.getByRole("button", { name: "Back to text" });
        const previous = search.getByRole("button", { name: "Find previous" });
        const next = search.getByRole("button", { name: "Find next" });
        const status = search.getByRole("status");
        await input.fill("indigo-key");
        await page.keyboard.press("Enter");
        await status.getByText(/1\/2/).waitFor();
        assert.notEqual(await currentPage(), "1", "first match must cross a real page boundary");
        const foundPage = await currentPage();
        await page.waitForTimeout(260); // Includes the deferred scroll/tooltip cleanup that used to blur search.
        assert.equal(await focused(input), true);
        await page.keyboard.press("ArrowRight");
        assert.equal(await currentPage(), foundPage, "arrow moves the search caret, not the reading page");
        await page.keyboard.press("Enter");
        await status.getByText(/2\/2/).waitFor();
        await page.keyboard.press("Shift+Enter");
        await status.getByText(/1\/2/).waitFor();
        assert.equal(await focused(input), true);

        await page.keyboard.press("Tab");
        assert.equal(await focused(previous), true);
        await page.keyboard.press("Tab");
        assert.equal(await focused(next), true);
        const geometry = await page.evaluate(() => {
            const panel = document.getElementById("searchDlg");
            const pagination = document.getElementById("pagination");
            const p = panel.getBoundingClientRect(), nav = pagination.getBoundingClientRect();
            const target = pagination.querySelector("a.page.active");
            const r = target.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return { top: p.top, navBottom: nav.bottom, navHit: target.contains(hit),
                width: p.width, viewport: innerWidth, pageWidth: document.documentElement.scrollWidth };
        });
        assert.ok(geometry.top >= geometry.navBottom && geometry.navHit && geometry.pageWidth === geometry.viewport,
            JSON.stringify(geometry));
        await navigation.focus();
        assert.equal(await focused(navigation), true, "visible pagination remains non-modal and focusable");

        await back.press("Enter");
        assert.equal(await focused(page.locator("#content")), true, "back-to-text can leave the open search dock");
        assert.equal(await search.isVisible(), true);
        await page.keyboard.press("f");
        assert.equal(await focused(input), true, "reader shortcut brings the same search back into focus");
        assert.equal(await input.inputValue(), "indigo-key");

        await openSettings();
        await page.keyboard.press("Escape");
        await closeSettings.waitFor({ state: "hidden" });
        assert.equal(await search.isVisible(), true, "Escape dismisses the top settings dialog, not the dock");
        assert.equal(await focused(gear), true);
        await searchButton.press("Enter");
        assert.equal(await focused(input), true);
        await page.keyboard.press("Escape");
        await search.waitFor({ state: "hidden" });
        assert.equal(await focused(searchButton), true, "Escape returns to the search opener");
        console.log("Reader keyboard/search: settings return, slider/inputs, block-size dock, unobscured pagination, repeated hits, return to text and settings Escape passed");
    } finally {
        await page.close();
    }
}
