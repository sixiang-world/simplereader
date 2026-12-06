import assert from "node:assert/strict";
import { firefox } from "playwright-core";
import { withBrowserTest } from "./helpers/browser.mjs";

const text = Array.from({ length: 7 }, (_, ch) => [
    `Chapter ${ch + 1}`,
    ...Array.from({ length: 110 }, (_, p) => `Passage ${ch}-${p}: a synthetic theme keyboard test fixture.`),
].join("\n")).join("\n\n");

async function check(browser, base) {
    const context = await browser.newContext({ viewport: { width: 390, height: 670 }, locale: "en-US", hasTouch: true });
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(8500);
        const focused = locator => locator.evaluate(el => el.ownerDocument.activeElement === el);
        const settled = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const gear = page.locator("#setting-btn");
        const changeMode = async (control, activate, dark) => {
            await activate();
            await page.waitForFunction(dark => {
                return document.documentElement.dataset.theme === (dark ? "dark" : "light") &&
                    document.getElementById("darkmode-toggle-btn").getAttribute("aria-checked") === String(dark);
            }, dark);
            assert.equal(await control.getAttribute("aria-checked"), String(dark));
        };
        const tabToTheme = async theme => {
            await gear.focus();
            await page.keyboard.press("Shift+Tab");
            assert.ok(await focused(theme), "reverse Tab from the adjacent gear must reach the visible switch");
            await page.keyboard.press("Tab");
            assert.ok(await focused(gear), "forward Tab returns to the adjacent gear");
            await page.keyboard.press("Shift+Tab");
            assert.ok(await focused(theme));
        };
        const openGeneral = async () => {
            await gear.click();
            await page.locator("#setting-tab-general").click();
            await settled();
        };
        const copyMustOfferManualFallback = async (name, copyLabel) => {
            const field = page.getByRole("textbox", { name, exact: true });
            await field.focus();
            await page.keyboard.press("Tab");
            const copy = page.getByRole("button", { name: copyLabel, exact: true });
            assert.ok(await focused(copy));
            await page.keyboard.press("Enter");
            await page.locator(".share-url-copy-status").getByText(/selected link|已选中的链接/).waitFor();
            assert.ok(await focused(field), "the named field receives focus after automatic copy fails");
            assert.ok(await field.evaluate(el => el.readOnly && el.selectionStart === 0 && el.selectionEnd === el.value.length));
        };

        await page.goto(base + "/?auto_open_last_book=false");
        await page.waitForFunction(() => document.querySelector("#dropzone-text")?.classList.contains("dropzone-text-text"));
        await page.evaluate(() => window.fetchVersionDataPromise);
        const changelog = page.locator(".changelog-popup");
        if (await changelog.isVisible()) await changelog.getByRole("button").last().click();
        await changelog.waitFor({ state: "hidden" });
        const theme = page.getByRole("switch", { name: "Dark mode", exact: true });
        await theme.waitFor();

        await tabToTheme(theme);
        assert.equal(await theme.getAttribute("aria-checked"), "false");
        await changeMode(theme, () => page.keyboard.press("Space"), true);
        assert.ok(await focused(theme));
        await changeMode(theme, () => page.keyboard.press("Enter"), false);
        await changeMode(theme, () => theme.tap(), true);
        await changeMode(theme, () => theme.click(), false);

        const [chooser] = await Promise.all([
            page.waitForEvent("filechooser"), page.locator("#open-reader-files").click(),
        ]);
        await chooser.setFiles({ name: "Theme keyboard fixture.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
        await page.locator("#content p").first().waitFor();
        await tabToTheme(theme);
        assert.equal(await page.locator("#pagination a.page.active").textContent(), "1");
        await changeMode(theme, () => page.keyboard.press("Space"), true);
        assert.equal(await page.locator("#pagination a.page.active").textContent(), "1", "activating the switch does not also page");
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(() => document.querySelector("#pagination a.page.active")?.textContent === "2");

        await page.evaluate(() => {
            navigator.clipboard.writeText = async () => { throw new DOMException("Synthetic clipboard unavailable", "NotAllowedError"); };
            document.execCommand = () => false;
        });
        await openGeneral();
        await copyMustOfferManualFallback("Settings share link", "Copy");
        await page.locator("#setting_ui_language").selectOption("zh");
        await page.waitForFunction(() => document.documentElement.dataset.lang === "zh");
        await copyMustOfferManualFallback("配置分享链接", "复制");
        await page.keyboard.press("Escape");
        await page.locator("#settings-menu").waitFor({ state: "hidden" });
        assert.ok(await focused(gear));
        const zhTheme = page.getByRole("switch", { name: "深色模式", exact: true });
        assert.equal(await zhTheme.getAttribute("aria-checked"), "true");
        await page.goto(base);
        await zhTheme.waitFor();
        assert.equal(await zhTheme.getAttribute("aria-checked"), "true", "dark mode and language persist across navigation");
        console.log(`Theme and share AX (${browser.version()}): Tab, Space, Enter, touch/click, page shortcuts, localized naming, copy-failure focus and selection passed`);
    } finally {
        await context.close();
    }
}

await withBrowserTest(async ({ browser, productionURL }) => {
    await check(browser, productionURL);
    if (!process.env.FIREFOX_EXECUTABLE_PATH) return;
    const other = await firefox.launch({ headless: true, executablePath: process.env.FIREFOX_EXECUTABLE_PATH });
    try { await check(other, productionURL); }
    finally { await other.close(); }
});
