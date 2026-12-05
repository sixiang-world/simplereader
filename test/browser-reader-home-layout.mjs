import assert from 'node:assert/strict';
import { withBrowserTest } from './helpers/browser.mjs';

await withBrowserTest(async ({ browser, productionURL }) => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 920, height: 480 }]) {
        const page = await browser.newPage({ viewport });
        const choose = page.locator('#open-reader-files');
        const logo = page.locator('#dropzone-img');
        const shelf = page.locator('.bookshelf');
        async function checkSpacing(populated = false) {
            await page.waitForFunction(full => document.querySelector('#dropzone-img')?.classList.contains(
                full ? 'dropzone-img-custom' : 'dropzone-img-default'), populated);
            await page.waitForFunction(full => {
                const logo = document.querySelector('#dropzone-img').getBoundingClientRect();
                const choose = document.querySelector('#open-reader-files').getBoundingClientRect();
                const shelf = document.querySelector('.bookshelf')?.getBoundingClientRect();
                return choose.top >= logo.bottom + 4 && choose.height >= 44 &&
                    choose.top >= 0 && choose.bottom <= innerHeight &&
                    Math.abs(choose.x + choose.width / 2 - innerWidth / 2) < 2 &&
                    (!full || choose.bottom <= shelf.top);
            }, populated);
            assert.equal(await choose.isVisible(), true);
            assert.equal(await logo.isVisible(), true);
            assert.equal(await shelf.isVisible(), populated);
        }
        try {
            await page.goto(productionURL + '/reader/?ui_language=zh');
            await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
            const changelog = page.locator('.changelog-popup');
            if (await changelog.isVisible()) {
                await page.keyboard.press('Escape');
                await changelog.waitFor({ state: 'hidden' });
            }
            await checkSpacing();
            const [picker] = await Promise.all([page.waitForEvent('filechooser'), choose.click()]);
            await picker.setFiles(Array.from({ length: 6 }, (_, i) => ({
                name: 'fixture-' + i + '.txt', mimeType: 'text/plain', buffer: Buffer.from('中文书架回归样本 ' + i),
            })));
            await shelf.locator('.book[data-filename="fixture-5.txt"]').waitFor();
            await checkSpacing(true);
            console.log(`${viewport.width}×${viewport.height}: clickable import remains visibly below the logo with and without books`);
        } finally { await page.close(); }
    }
});
