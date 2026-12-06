/** Reader-level regressions for private TXT opens and failed bookshelf transactions. */
import assert from 'node:assert/strict';
import { withBrowserTest } from './helpers/browser.mjs';

await withBrowserTest(async ({ browser, baseURL }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    // Keep the settings menu's intentionally deferred picker creation pending
    // until after the empty-profile storage baseline, regardless of CPU speed.
    await page.addInitScript(() => {
        if (new URL(location.href).searchParams.get('anonymous_mode') !== 'true') return;
        const real = window.setTimeout.bind(window);
        const pending = [];
        window.releaseSettingsPickersForTest = () => {
            window.setTimeout = real;
            for (const run of pending) run();
            return pending.length;
        };
        window.setTimeout = (callback, delay, ...args) => {
            if (delay === 200 && typeof callback === 'function' &&
                callback.toString().includes('colorPickerTornDown')) {
                pending.push(() => callback(...args));
                return -1;
            }
            return real(callback, delay, ...args);
        };
    });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const start = async anonymous => {
        await page.goto(baseURL + '/?ui_language=en&auto_open_last_book=false&anonymous_mode=' + anonymous);
        await page.waitForFunction(async () => (await import('/client/src/config/variables.js')).VARS.SETTINGS_INITIALIZED);
        await page.evaluate(() => window.Swal.close());
    };
    const state = () => page.evaluate(async () => {
        const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
        return { keys: Object.entries(localStorage).sort(), rows: (await bookshelf.db.listBackupBooks()).map(r => r.name).sort() };
    });
    await start(true);
    await page.evaluate(() => localStorage.setItem('STR-Filename', 'previous-normal-book'));
    const before = await state();
    for (const route of ['choose', 'drop']) {
        const name = 'private-regression-' + route + '.txt';
        const body = 'Private reading marker ' + route;
        if (route === 'choose') {
            const dialog = page.waitForEvent('filechooser');
            await page.locator('#open-reader-files').click();
            await (await dialog).setFiles({ name, mimeType:'text/plain', buffer:Buffer.from(body) });
        } else {
            await page.evaluate(async ({name, body}) => {
                const { DOM_ELEMENT } = await import('/client/src/config/index.js');
                const dt = new DataTransfer();
                dt.items.add(new File([body], name, { type:'text/plain' }));
                DOM_ELEMENT.DROPZONE_OVERLAY.dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:dt }));
            }, { name, body });
        }
        await page.locator('#content').getByText(body, { exact:true }).first().waitFor();
        if (route === 'choose') {
            assert.ok(await page.evaluate(() => window.releaseSettingsPickersForTest()) > 0,
                'a real deferred picker must initialize during anonymous reading');
            await page.waitForFunction(() => {
                const inputs = [...document.querySelectorAll('.myColor')];
                return inputs.length === 6 && inputs.every(input => input._colorPicker);
            });
            // Drain the frame in which a synthetic constructor callback used to
            // write the theme defaults. Compare the full store, not just book keys.
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            assert.deepEqual(await state(), before, 'picker construction did not write any settings while a private book is open');
        }
        await page.keyboard.press('Escape');
        await page.locator('#open-reader-files').waitFor({state:'visible'});
        const after = await state();
        assert.deepEqual(after.rows, before.rows);
        assert.deepEqual(after.keys, before.keys, 'anonymous single TXT must not leave any persistent localStorage changes');
    }
    await start(false);
    const color = page.locator('#setting_light_mainColor_active');
    await page.waitForFunction(() => Boolean(document.getElementById('setting_light_mainColor_active')._colorPicker));
    await page.locator('#setting-btn').click();
    await page.locator('#setting-tab-theme').click();
    await color.click();
    const picker = page.locator('.color-picker input[name="value"]');
    await picker.fill('#123456');
    await picker.press('Tab');
    await page.waitForFunction(() => localStorage.getItem('light_mainColor_active') === '#123456');
    await page.locator('#settings-close').click();
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#open-reader-files').click();
    await (await chooser).setFiles([
        {name:'README', mimeType:'text/plain', buffer:Buffer.from('Portable no-suffix original')},
        {name:'valid.txt', mimeType:'text/plain', buffer:Buffer.from('Other fixture original')},
    ]);
    const cards = page.locator('.book[data-book-id]');
    await cards.nth(1).waitFor();
    await page.evaluate(async () => {
        const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
        window.restoreDb = [bookshelf.db.removeBook, bookshelf.db.removeAllBooks];
        bookshelf.db.removeBook = bookshelf.db.removeAllBooks = async () => { throw Error('simulated transaction rejection'); };
    });
    await cards.first().locator('.cover-container').hover();
    await cards.first().locator('.delete-btn').click();
    await page.getByText(/Could not delete books|删除失败/).first().waitFor();
    assert.equal(await cards.count(), 2, 'single delete failure keeps both visible');
    await page.locator('.booklist-remove-all').click();
    await page.locator('.custom-popup-confirm-btn').click();
    await page.getByText(/Could not delete books|删除失败/).nth(1).waitFor();
    assert.equal((await state()).rows.length, 2, 'failed clear retains both originals');
    assert.equal(await cards.count(), 2);
    await page.evaluate(async () => {
        const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
        [bookshelf.db.removeBook, bookshelf.db.removeAllBooks] = window.restoreDb;
    });
    await page.reload();
    await cards.nth(1).waitFor();
    assert.equal(await cards.count(), 2);
    assert.deepEqual(errors, []);
    await context.close();
    console.log('Private TXT chooser/drop leave storage unchanged; transactional failures keep both books across a reload');
});
