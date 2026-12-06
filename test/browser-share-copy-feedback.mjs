import assert from 'node:assert/strict';
import { withBrowserTest } from './helpers/browser.mjs';

await withBrowserTest(async ({ browser, productionURL }) => {
    const newPage = async context => {
        await context.addInitScript(() => {
            localStorage.setItem('auto_open_last_book', 'false');
            localStorage.setItem('ui_language', 'en');
            localStorage.setItem('respectUserLangSetting', 'true');
        });
        const page = await context.newPage();
        page.setDefaultTimeout(7000);
        await page.goto(productionURL + '/', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
        await page.evaluate(() => window.Swal.close());
        await page.locator('#setting-btn').click();
        await page.locator('#setting-tab-general').click();
        return page;
    };
    const context = await browser.newContext({ viewport: { width: 390, height: 780 } });
    try {
        const page = await newPage(context);
        await page.evaluate(() => {
            const pending = [];
            window.qaClip = { pending, legacyCalls: 0, legacyResult: false };
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: { writeText: () => new Promise((resolve, reject) => pending.push({resolve, reject})) },
            });
            document.execCommand = () => {
                window.qaClip.legacyCalls++;
                if (window.qaClip.legacyResult instanceof Error) throw window.qaClip.legacyResult;
                return window.qaClip.legacyResult;
            };
        });

        const copy = page.locator('#config-share-url-copy-btn');
        const input = page.locator('#config-share-url');
        const status = page.locator('.share-url-wrapper [role="status"]');
        const label = () => copy.innerText();
        const click = async count => {
            await copy.click();
            await page.waitForFunction(expected => window.qaClip.pending.length === expected, count);
        };
        const settle = (idx, good) => page.evaluate(([idx, good]) => {
            const pending = window.qaClip.pending[idx];
            if (good) pending.resolve();
            else pending.reject(new DOMException('Unavailable in the isolated test', 'NotAllowedError'));
        }, [idx, good]);
        const legacyCalls = () => page.evaluate(() => window.qaClip.legacyCalls);
        const settlesOn = text => page.waitForFunction(expected => document.getElementById('config-share-url-copy-btn').textContent === expected, text);
        const failedText = /copy the selected link manually/i;

        // Reproduce the old stale success: prior successful label is visible when the next action fails.
        await click(1);
        await settle(0, true);
        await settlesOn('✓ Copied!');
        await click(2);
        await settle(1, false);
        await page.waitForFunction(() => window.qaClip.legacyCalls === 1);
        assert.equal(await label(), 'Copy', 'failed copy kept the previous success label');
        await status.getByText(failedText).waitFor();
        assert.equal(await status.getAttribute('aria-live'), 'polite');
        assert.equal(await status.evaluate(e => {
            const box = e.getBoundingClientRect();
            return box.width > 0 && box.left >= 0 && box.right <= window.innerWidth;
        }), true, 'the failure hint fits within a 390px viewport');
        assert.equal(await input.evaluate(e =>
            e.readOnly && document.activeElement === e && e.selectionStart === 0 && e.selectionEnd === e.value.length), true,
        'URL remains read-only, selected and focused for keyboard or manual copy');

        // Switch UI language during the failure and then recover with a genuine second kind of success.
        await page.locator('#setting_ui_language').selectOption('zh');
        await status.getByText(/请手动复制已选中的链接/).waitFor();
        assert.equal(await label(), '复制');
        await page.locator('#setting_ui_language').selectOption('en');
        await status.getByText(failedText).waitFor();
        await page.evaluate(() => { window.qaClip.legacyResult = true; });
        await click(3);
        await settle(2, false);
        await settlesOn('✓ Copied!');
        assert.equal(await status.textContent(), '');
        assert.equal(await legacyCalls(), 2);
        assert.equal(await input.evaluate(e => e.readOnly), true);

        // A slow success must not replace a more recent failure. A stale rejection must not run fallback.
        await page.evaluate(() => { window.qaClip.legacyResult = new Error('simulated unsupported legacy method'); });
        await click(4);
        await click(5);
        await settle(4, false);
        await status.getByText(failedText).waitFor();
        await settle(3, true);
        assert.equal(await label(), 'Copy');
        await status.getByText(failedText).waitFor();
        assert.equal(await input.evaluate(e => e.readOnly && document.activeElement === e), true);
        assert.equal(await legacyCalls(), 3);
        await click(6);
        await click(7);
        await settle(6, true);
        await settlesOn('✓ Copied!');
        await settle(5, false);
        assert.equal(await label(), '✓ Copied!');
        assert.equal(await legacyCalls(), 3, 'a stale rejection did not disturb the newer success or clipboard');
        await settlesOn('Copy');
        assert.equal(await status.textContent(), '');

        await click(8);
        await settle(7, false);
        await status.getByText(failedText).waitFor();
        await page.waitForFunction(() => !document.querySelector('.share-url-copy-status')?.textContent);
        assert.equal(await label(), 'Copy');
        assert.equal(await input.evaluate(e => e.selectionEnd - e.selectionStart === e.value.length), true);
    } finally {
        await context.close();
    }

    // In Chromium, legacy copying itself works in this disposable localhost page when the modern API is missing.
    const nativeContext = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    try {
        const page = await newPage(nativeContext);
        const copy = page.locator('#config-share-url-copy-btn');
        await page.evaluate(() => {
            const real = navigator.clipboard;
            const exec = document.execCommand.bind(document);
            window.qaNative = { modernAttempted: 0, modernSucceeded: 0, legacySucceeded: 0 };
            Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
                writeText(text) {
                    window.qaNative.modernAttempted++;
                    return real.writeText(text).then(() => { window.qaNative.modernSucceeded++; });
                },
            } });
            document.execCommand = (...args) => {
                const result = exec(...args);
                if (result && args[0] === 'copy') window.qaNative.legacySucceeded++;
                return result;
            };
        });
        await copy.click();
        const copied = () => page.waitForFunction(() => document.getElementById('config-share-url-copy-btn').textContent === '✓ Copied!');
        await copied();
        const actual = await page.evaluate(() => window.qaNative);
        assert.equal(actual.modernAttempted, 1);
        assert.equal(actual.modernSucceeded + actual.legacySucceeded, 1, 'an actual browser write succeeded');
        await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
        await copy.click();
        await copied();
        assert.equal(await page.evaluate(() => window.qaNative.legacySucceeded), actual.legacySucceeded + 1,
            'normal browser fallback succeeds when the modern API is missing');
        assert.equal(await page.locator('#config-share-url').evaluate(e => e.readOnly), true);
    } finally {
        await nativeContext.close();
    }
    console.log('share copy: success/failure/recovery, latest attempt, usable manual selection, limited localized status, and native legacy success passed');
});
