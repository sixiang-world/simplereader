import assert from "node:assert/strict";
import { focused, openKeyboardFixture } from "./reader-keyboard-search.mjs";

export async function assertSettingsLanguageKeyboard({ browser, baseURL, productionURL = baseURL }) {
    const page = await openKeyboardFixture(browser, productionURL, { width: 320, height: 568 });
    const settings = page.getByRole("dialog");
    const select = page.locator("#setting_ui_language");
    const gear = page.locator("#setting-btn");
    try {
        await gear.press("Enter");
        await settings.getByRole("button", { name: "General" }).press("Enter");
        const visited = [];
        for (let i = 0; i < 20 && !await focused(select); i++) {
            await page.keyboard.press("Tab");
            visited.push(await page.evaluate(() => document.activeElement.id || document.activeElement.tagName));
        }
        assert.equal(await focused(select), true, "Tab reaches the native selector: " + visited.join(", "));
        await settings.getByRole("combobox", { name: "UI Language" }).waitFor();
        assert.equal(await select.inputValue(), "auto");
        const box = await select.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= 320 && box.height >= 44, JSON.stringify(box));
        assert.match(await select.ariaSnapshot(), /Auto Detect/);
        await page.keyboard.press("ArrowDown");
        await settings.getByRole("combobox", { name: "界面语言" }).waitFor();
        assert.equal(await select.inputValue(), "zh");
        assert.equal(await focused(select), true, "live language change does not replace the keyboard target");
        assert.match(await select.ariaSnapshot(), /自动检测/);
        assert.match(await select.ariaSnapshot(), /简体中文.*selected/);

        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.getElementById("setting_ui_language").matches(":open"));
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.getElementById("setting_ui_language").matches(":open"));
        assert.equal(await settings.isVisible(), true, "Escape first closes the native picker, not settings");
        assert.equal(await select.inputValue(), "zh", "dismissing the picker must not change the selection");
        assert.equal(await focused(select), true);

        await page.keyboard.press("ArrowDown");
        await settings.getByRole("combobox", { name: "UI Language" }).waitFor();
        assert.equal(await select.inputValue(), "en");
        assert.match(await select.ariaSnapshot(), /English.*selected/);
        await page.keyboard.press("Escape");
        await settings.waitFor({ state: "hidden" });
        assert.equal(await focused(gear), true, "Escape with the picker closed returns focus to the settings opener");
        await page.reload();
        await page.waitForFunction(() => localStorage.getItem("UILang") === "en" && document.documentElement.dataset.lang === "en");
        await gear.press("Enter");
        await settings.getByRole("button", { name: "General" }).press("Enter");
        assert.equal(await select.inputValue(), "en", "committed language survives reload");
        console.log("320px native language selector: Tab, Chinese/English screen-reader labels, ArrowDown, Enter/picker, Escape/layer focus, persistence passed");
    } finally {
        await page.close();
    }
}
