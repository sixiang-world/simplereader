import assert from 'node:assert/strict';
import { withBrowserTest } from './helpers/browser.mjs';

const keys = [
    'anonymous_mode', 'epub_original_layout', 'show_line_numbers', 'ui_language',
    'UILang', 'respectUserLangSetting', 'p_fontSize', 'light_bgColor', 'dark_bgColor',
    'infinite_scroll_mode', 'infinite_scroll_easy_mode',
];

await withBrowserTest(async ({ browser, baseURL }) => {
    for (const durableAnonymous of [true, false]) {
        const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1100, height: 750 } });
        await context.addInitScript(durable => {
            if (localStorage.getItem('qa-settings-seeded')) return;
            for (const [key, value] of Object.entries({
                'qa-settings-seeded': true, anonymous_mode: durable, ui_language: 'en', UILang: 'en',
                respectUserLangSetting: true, epub_original_layout: false, show_line_numbers: false,
                auto_open_last_book: false, t2s_enabled: false, light_bgColor: '#f4ead7',
            })) localStorage.setItem(key, String(value));
        }, durableAnonymous);
        const page = await context.newPage();
        try {
            const load = async (query = '') => {
                await page.goto(baseURL + '/' + query, { waitUntil: 'domcontentloaded' });
                await page.waitForFunction(async () => {
                    const { VARS } = await import('/client/src/config/variables.js');
                    return VARS.SETTINGS_INITIALIZED && VARS.CUSTOM_FONTS_LOADED;
                });
                await page.evaluate(() => window.Swal.close());
            };
            const snapshot = () => page.evaluate(list => Object.fromEntries(list.map(key => [key, localStorage.getItem(key)])), keys);
            const settings = page.locator('#settings-menu');
            const trigger = page.locator('#setting-btn');
            const open = async (tab = 'general') => {
                await trigger.click();
                await settings.waitFor({ state: 'visible' });
                await page.locator('#setting-tab-' + tab).click();
            };
            const query = '?anonymous_mode=' + !durableAnonymous
                + '&epub_original_layout=true&show_line_numbers=true&ui_language=zh&dark_bgColor=%23123456';
            await load();
            const before = await snapshot();
            await load(query);
            for (const close of [
                () => page.keyboard.press('Escape'),
                () => page.locator('#settings-overlay').click({ position: { x: 5, y: 5 } }),
                () => page.locator('#settings-close').click(),
            ]) {
                await open();
                assert.equal(await page.locator('#setting_anonymous_mode').isChecked(), !durableAnonymous);
                assert.equal(await page.locator('#setting_show_line_numbers').isChecked(), true);
                assert.equal(await page.locator('#setting_epub_original_layout').isChecked(), true);
                assert.equal(await page.locator('html').getAttribute('data-lang'), 'zh');
                await close();
                await settings.waitFor({ state: 'hidden' });
                assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
                assert.deepEqual(await snapshot(), before, 'passive close persisted temporary URL values');
            }
            await open('content-style');
            await page.locator('#setting_p_fontSize').press('ArrowRight');
            const edited = await snapshot();
            assert.notEqual(edited.p_fontSize, before.p_fontSize);
            assert.deepEqual(edited, { ...before, p_fontSize: edited.p_fontSize });
            await page.locator('#settings-close').click();
            await settings.waitFor({ state: 'hidden' });
            await open('theme');
            const color = page.locator('#setting_light_bgColor');
            await page.waitForFunction(() => Boolean(document.querySelector('#setting_light_bgColor')._colorPicker));
            const previousColor = await color.inputValue();
            await color.click();
            const swatches = page.locator('.color-picker:not(.hidden) .color-picker__swatch');
            await swatches.first().waitFor();
            const palette = await swatches.evaluateAll(items => items.map(item => item.title));
            const picked = palette.findIndex(value => /^#[0-9a-f]{6}$/i.test(value) && value.toLowerCase() !== previousColor.toLowerCase());
            assert.ok(picked >= 0, JSON.stringify(palette));
            const expectedColor = palette[picked].toLowerCase();
            assert.notEqual(edited.light_bgColor?.toLowerCase(), expectedColor);
            await swatches.nth(picked).click();
            // A pre-existing stored color is already truthy before the picker's animation-frame save.
            await page.waitForFunction(expected => localStorage.getItem('light_bgColor')?.toLowerCase() === expected, expectedColor);
            const chosenColor = await color.inputValue();
            assert.equal(chosenColor.toLowerCase(), expectedColor);
            assert.deepEqual(await snapshot(), { ...edited, light_bgColor: chosenColor });
            await load();
            assert.equal((await color.inputValue()).toLowerCase(), expectedColor);
            assert.deepEqual(await snapshot(), { ...edited, light_bgColor: chosenColor });
            assert.equal(await page.locator('html').getAttribute('data-lang'), 'en');
            await open();
            assert.equal(await page.locator('#setting_anonymous_mode').isChecked(), durableAnonymous);
            assert.equal(await page.locator('#setting_show_line_numbers').isChecked(), false);
            assert.equal(await page.locator('#setting_epub_original_layout').isChecked(), false);
            await page.locator('#settings-close').click();
            await settings.waitFor({ state: 'hidden' });

            const text = 'Only local QA sample line. A real file with no private information.';
            const filename = durableAnonymous ? 'PrivateLifecycleQA.txt' : 'NormalLifecycleQA.txt';
            const chooser = page.waitForEvent('filechooser');
            await page.locator('#open-reader-files').click();
            await (await chooser).setFiles({ name: filename, mimeType: 'text/plain', buffer: Buffer.from(Array(30).fill(text).join('\n')) });
            await page.locator('#content').getByText(text, { exact: true }).first().waitFor();
            await page.keyboard.press('Escape');
            await page.locator('#open-reader-files').waitFor();
            assert.equal(await page.locator('[data-filename="' + filename + '"] .cover-container').count(), durableAnonymous ? 0 : 1);
            assert.equal((await snapshot()).UILang, 'en');

            await load('?scheme=Infinite%20Scroll&show_line_numbers=true');
            await open();
            assert.equal(await page.locator('#setting_anonymous_mode').isChecked(), true);
            assert.equal(await page.locator('#setting_infinite_scroll_mode').isChecked(), true);
            assert.equal(await page.locator('#setting_infinite_scroll_easy_mode').isChecked(), true);
            const importing = page.waitForEvent('filechooser');
            await page.locator('#settings-file-import').click();
            await (await importing).setFiles({
                name: 'synthetic-settings.json', mimeType: 'application/json',
                buffer: Buffer.from(JSON.stringify({ format: 'simplereader-settings', version: 1, settings: { show_line_numbers: true } })),
            });
            await page.getByRole('status').getByText('Settings imported').waitFor();
            assert.deepEqual(await snapshot(), { ...edited, light_bgColor: chosenColor, show_line_numbers: 'true' });
            const checkbox = page.locator('label.switch:has(#setting_anonymous_mode)');
            await checkbox.click();
            assert.equal((await snapshot()).anonymous_mode, 'false', 'explicit edit did not persist');
            await page.locator('#settings-reset-btn').click();
            assert.equal((await snapshot()).epub_original_layout, 'true', 'reset did not persist schema default');
            assert.equal((await snapshot()).anonymous_mode, 'false');
            assert.equal((await snapshot()).ui_language, 'auto');
            await load();
            assert.equal(await page.locator('html').getAttribute('data-lang'), 'en');
            assert.equal((await snapshot()).anonymous_mode, 'false');
            await open();
            const language = page.locator('#setting_ui_language');
            if (await language.isVisible()) {
                await language.selectOption('zh');
            } else {
                await page.locator('.select:has(#setting_ui_language) .select-styled').click();
                await page.locator('.select:has(#setting_ui_language) li[rel="zh"]').click({ position: { x: 4, y: 6 } });
            }
            assert.equal((await snapshot()).ui_language, 'zh');
            assert.equal((await snapshot()).UILang, 'zh');
            await load();
            assert.equal(await page.locator('html').getAttribute('data-lang'), 'zh');
        } finally {
            await context.close();
        }
    }
    console.log('settings lifecycle: passive closures, temporary language/preset, selective writes, exact-value import, explicit reset, and anonymous/normal TXT after reload passed');
});
