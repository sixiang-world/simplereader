import assert from 'node:assert/strict';
import { withBrowserTest } from './helpers/browser.mjs';

const seed = {
    UIMode: 'true', anonymous_mode: 'false', show_line_numbers: 'false',
    ui_language: 'en', UILang: 'en', respectUserLangSetting: 'true',
    dark_bgColor: '#272727', auto_open_last_book: 'false', t2s_enabled: 'false',
};
const stored = page => page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])), Object.keys(seed));
const state = page => page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    background: getComputedStyle(document.documentElement).getPropertyValue('--bgColor').trim().toLowerCase(),
    anonymous: document.getElementById('dropzone-text').classList.contains('dropzone-anonymous'),
    anonymousControl: document.getElementById('setting_anonymous_mode').checked,
    lineNumbers: document.getElementById('setting_show_line_numbers').checked,
    storedLangAttribute: document.documentElement.lang,
    visibleLang: document.documentElement.dataset.lang,
}));
const open = async page => {
    await page.locator('#setting-btn').click();
    await page.locator('#setting-tab-general').click();
};
const close = async page => {
    await page.locator('#settings-close').click();
    await page.locator('#settings-menu').waitFor({ state: 'hidden' });
};
const toggleTheme = async (page, theme) => {
    await page.locator('#darkmode-toggle-btn label').click();
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
};
const land = async (page, url) => {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#setting_anonymous_mode') && document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
    await page.evaluate(() => window.Swal.close());
};
const tests = {
    async 'theme toggles only the theme, leaving explicit edits and imports active'(page, root) {
        await land(page, root + '?anonymous_mode=true&show_line_numbers=true&dark_bgColor=%23123456');
        await toggleTheme(page, 'dark');
        const fromUrl = await state(page);
        assert.equal(fromUrl.background, '#123456', 'temporary color should take effect on entering its theme');
        assert.equal(fromUrl.anonymous, true, 'temporary anonymous mode should still be active before an edit');
        assert.equal((await stored(page)).anonymous_mode, 'false', 'temporary setting must not be saved');
        await toggleTheme(page, 'light');

        await open(page);
        await page.locator('label.switch:has(#setting_anonymous_mode)').click();
        assert.equal((await state(page)).anonymous, false);

        const chooser = page.waitForEvent('filechooser');
        await page.locator('#settings-file-import').click();
        await (await chooser).setFiles({
            name: 'synthetic-settings.json', mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify({
                format: 'simplereader-settings', version: 1,
                settings: { dark_bgColor: '#455566', show_line_numbers: false },
            })),
        });
        await page.locator('.settings-file-actions [role="status"]').getByText('Settings imported').waitFor();
        await close(page);
        const before = await stored(page);

        await toggleTheme(page, 'dark');
        const switched = await state(page);
        assert.deepEqual(
            [switched.anonymous, switched.anonymousControl, switched.lineNumbers, switched.background],
            [false, false, false, '#455566'],
            'switching themes neither re-reads the URL nor leaves controls and behaviour out of sync'
        );
        assert.deepEqual(await stored(page), { ...before, UIMode: 'false' });

        await land(page, root);
        assert.deepEqual(await state(page), switched, 'clean navigation should retain the edited preferences and theme');
    },
    async 'document language matches active UI on temporary and explicit switches'(page, root) {
        await land(page, root + '?ui_language=zh');
        const temporary = await state(page);
        assert.equal(temporary.visibleLang, 'zh');
        assert.equal(temporary.storedLangAttribute, 'zh', 'a screen reader must get the current language, including temporary UI');
        assert.equal((await stored(page)).ui_language, 'en', 'temporary UI language is not durable');

        await land(page, root);
        await open(page);
        const switcher = page.locator('#setting_ui_language');
        await switcher.selectOption('zh');
        assert.deepEqual(await page.locator('html').evaluate(e => [e.lang, e.dataset.lang]), ['zh', 'zh']);
        assert.equal((await stored(page)).ui_language, 'zh');
        await switcher.selectOption('en');
        assert.deepEqual(await page.locator('html').evaluate(e => [e.lang, e.dataset.lang]), ['en', 'en']);
        assert.equal((await stored(page)).ui_language, 'en');
    },
};
await withBrowserTest(async ({ browser, productionURL }) => {
    const failures = [];
    for (const [name, test] of Object.entries(tests)) {
        const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1100, height: 800 } });
        try {
            await context.addInitScript(initial => {
                if (localStorage.getItem('qa-effective-seeded')) return;
                for (const [key, value] of Object.entries(initial)) localStorage.setItem(key, value);
                localStorage.setItem('qa-effective-seeded', 'yes');
            }, seed);
            const page = await context.newPage();
            page.setDefaultTimeout(10000);
            await test(page, productionURL + '/');
            console.log('PASS ' + name);
        } catch (error) {
            failures.push(error);
            console.error('FAIL ' + name + '\n' + error.stack);
        } finally {
            await context.close();
        }
    }
    assert.equal(failures.length, 0);
});
