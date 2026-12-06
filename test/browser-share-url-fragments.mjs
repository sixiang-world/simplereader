import assert from "node:assert/strict";
import { firefox } from "playwright-core";
import { withBrowserTest } from "./helpers/browser.mjs";

async function check(browser, base) {
    const context = await browser.newContext({ viewport: { width: 390, height: 670 }, locale: "en-US" });
    try {
        await context.addInitScript(() => {
            if (!localStorage.getItem("share-fragment-fixture-seeded")) {
                localStorage.setItem("anonymous_mode", "false");
                localStorage.setItem("show_line_numbers", "false");
                localStorage.setItem("auto_open_last_book", "false");
                localStorage.setItem("share-fragment-fixture-seeded", "true");
            }
            // Record the state at the actual legacy cleanup. Other startup
            // handlers may independently publish bookshelf state afterwards.
            const replace = history.replaceState.bind(history);
            if (location.hash.startsWith("#!")) replace({ type: "bookshelf", fixture: 42 }, "");
            window.history.replaceState = (state, title, url) => {
                const cleaning = location.hash.startsWith("#!") && url && !new URL(url, location.href).hash;
                const before = history.state;
                const result = replace(state, title, url);
                if (cleaning) window.shareFixtureCleanup = { before, after: history.state };
                return result;
            };
        });
        const page = await context.newPage();
        page.setDefaultTimeout(8500);
        const land = async suffix => {
            await page.goto(base + "/" + suffix);
            await page.waitForFunction(() => document.querySelector("#dropzone-text")?.classList.contains("dropzone-text-text"));
            if (await page.locator(".changelog-popup").isVisible()) await page.keyboard.press("Escape");
        };
        const share = async () => {
            await page.locator("#setting-btn").click();
            await page.locator("#setting-tab-general").click();
            const result = new URL(await page.locator("#config-share-url").inputValue());
            await page.locator("#settings-close").click();
            await page.locator("#settings-menu").waitFor({ state: "hidden" });
            return result;
        };
        const query = "?probe=a%20b&probe=second&ui_language=zh&show_line_numbers=true&anonymous_mode=true";
        const verifyEffective = async option => {
            assert.equal(await page.locator("#setting_show_line_numbers").isChecked(), option);
            assert.equal(await page.locator("#setting_anonymous_mode").isChecked(), option);
            assert.equal(await page.locator("#dropzone-text").evaluate(el => el.classList.contains("dropzone-anonymous")), option);
            assert.deepEqual(await page.evaluate(() => ["show_line_numbers", "anonymous_mode"].map(k => localStorage.getItem(k))), ["false", "false"]);
        };
        await land(query + "#section");
        assert.equal(new URL(page.url()).search, query, "ordinary startup keeps the full query");
        assert.equal(new URL(page.url()).hash, "#section");
        assert.equal(await page.locator("html").getAttribute("data-lang"), "zh");
        await verifyEffective(true);
        const initial = await share();
        assert.deepEqual(initial.searchParams.getAll("probe"), ["a b", "second"], "duplicate unrelated keys are shared unchanged");
        assert.equal(initial.hash, "#section");
        assert.equal(initial.searchParams.get("show_line_numbers"), "true");
        assert.equal(initial.searchParams.get("anonymous_mode"), "true");

        await page.evaluate(() => { location.hash = "appendix"; });
        await page.waitForURL(url => url.hash === "#appendix");
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal((await share()).hash, "#appendix");
        await page.goBack();
        await page.waitForURL(url => url.hash === "#section");
        assert.equal((await share()).hash, "#section", "Back does not scrub ordinary fragments");

        // A fresh document (not a hash-only navigation) runs the seeded-history fixture.
        await page.goto("about:blank");
        await land(query + "#!legacy-reader");
        await page.waitForURL(url => url.hash === "");
        assert.equal(new URL(page.url()).search, query, "legacy cleanup removes only its fragment");
        const historyAtCleanup = await page.evaluate(() => window.shareFixtureCleanup);
        assert.ok(historyAtCleanup, "the cleanup replaces the existing entry rather than adding a second one");
        assert.deepEqual(historyAtCleanup.after, historyAtCleanup.before);
        const legacy = await share();
        assert.deepEqual(legacy.searchParams.getAll("probe"), ["a b", "second"]);
        assert.equal(legacy.hash, "");
        await verifyEffective(true);

        // The actual historical pagination placeholder uses a literal '#!'.
        await page.evaluate(() => { location.hash = "!"; });
        await page.waitForFunction(() => !location.hash);
        assert.equal(new URL(page.url()).search, query);
        await land("?open-file=1&probe=desktop#handoff");
        assert.equal(new URL(page.url()).search, "?probe=desktop");
        assert.equal(new URL(page.url()).hash, "#handoff");
        const handoff = await share();
        assert.equal(handoff.hash, "#handoff");
        assert.equal(handoff.searchParams.has("open-file"), false);
        await verifyEffective(false);
        console.log(`Share URL (${browser.version()}): ordinary fragments/query, hashchange/Back, legacy hashbang, system marker and temporary/anonymous settings passed`);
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
