/** Reader-level regressions for private TXT opens and failed bookshelf transactions. */
import assert from 'node:assert/strict';
import { withBrowserTest } from './helpers/browser.mjs';

await withBrowserTest(async ({ browser, baseURL }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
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
        await page.keyboard.press('Escape');
        await page.locator('#open-reader-files').waitFor({state:'visible'});
        const after = await state();
        assert.deepEqual(after.rows, before.rows);
        assert.deepEqual(after.keys, before.keys, 'anonymous single TXT must not leave any persistent localStorage changes');
    }
    await start(false);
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
