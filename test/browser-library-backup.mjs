import assert from 'node:assert/strict';
import { withBrowserTest } from './helpers/browser.mjs';

await withBrowserTest(async ({ browser, baseURL, productionURL }) => {
    const from = await browser.newPage();
    const to = await browser.newPage();
    try {
        await Promise.all([from, to].map(async page => {
            await page.goto(baseURL);
            await page.waitForSelector('#library-backup-controls button', { state: 'attached' });
        }));
        const bytes = await from.evaluate(async () => {
            const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
            const { writeBookProgress, readBookProgress } = await import('/client/src/core/book-progress.js');
            const { exportLibraryVolumes, restoreLibraryVolume } = await import('/client/src/modules/bookshelf/library-backup.js');
            for (const [id, text, line] of [['same.txt', 'original one', 4], ['book:' + 'a'.repeat(32), 'original one', 7]]) {
                await bookshelf.db.putBook(id, new File([text], 'same.txt', { type: 'text/plain' }));
                writeBookProgress(id, 'line', line);
                writeBookProgress(id, 'position', JSON.stringify({ version: 1, kind: 'txt', line, signature: 'ab0' }));
                writeBookProgress(id, 'bookmarks', JSON.stringify([{ id: 'synthetic-' + line }]));
            }
            async function takeSnapshot() {
                for await (const { blob } of exportLibraryVolumes(bookshelf.db)) return [...new Uint8Array(await blob.arrayBuffer())];
            }
            const first = await takeSnapshot();
            writeBookProgress('same.txt', 'line', 19);
            writeBookProgress('same.txt', 'bookmarks', '[]');
            const second = await takeSnapshot();
            const source = await restoreLibraryVolume(bookshelf.db, new Blob([Uint8Array.from(first)]));
            if (source.added || source.skipped !== 2 || source.failed.length) throw Error('Restore duplicated the source shelf');
            if (readBookProgress('same.txt', 'line') !== '19' || readBookProgress('same.txt', 'bookmarks') !== '[]') throw Error('Older archive replaced current reading state');
            return [first, second];
        });
        const restored = await to.evaluate(async bytes => {
            const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
            const { readBookProgress } = await import('/client/src/core/book-progress.js');
            const { restoreLibraryVolume } = await import('/client/src/modules/bookshelf/library-backup.js');
            const file = new File([Uint8Array.from(bytes[0])], 'library.zip');
            const reports = await Promise.all([restoreLibraryVolume(bookshelf.db, file), restoreLibraryVolume(bookshelf.db, file)]);
            const newer = await restoreLibraryVolume(bookshelf.db, new Blob([Uint8Array.from(bytes[1])]));
            const rows = await bookshelf.db.getBookList();
            const contents = await Promise.all(rows.map(async row => [
                row.displayName,
                await (await bookshelf.db.getOriginalBook(row.name)).data.text(),
                readBookProgress(row.name, 'line'), readBookProgress(row.name, 'bookmarks'),
            ]));
            const corrupted = await JSZip.loadAsync(await file.arrayBuffer());
            const manifest = JSON.parse(await corrupted.file('manifest.json').async('text'));
            const target = manifest.books[0];
            const targetKey = 'book:' + target.bookId;
            const inspect = async () => [(await (await bookshelf.db.getOriginalBook(targetKey)).data.text()), readBookProgress(targetKey, 'line'), readBookProgress(targetKey, 'bookmarks')];
            const before = await inspect();
            // A different legitimate original with the same identity, not a corrupt ZIP.
            const impostor = await JSZip.loadAsync(await file.arrayBuffer());
            const content = new TextEncoder().encode('replacement original');
            const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', content))].map(x => x.toString(16).padStart(2, '0')).join('');
            impostor.file('books/' + target.id, content);
            impostor.file('manifest.json', JSON.stringify({ ...manifest, books: [{ ...target, size: content.length, sha256, progress: { line: '99', bookmarks: '[]' } }] }));
            const conflict = await restoreLibraryVolume(bookshelf.db, await impostor.generateAsync({ type: 'blob' }));
            const after = await inspect();
            const legacy = await JSZip.loadAsync(await file.arrayBuffer());
            const legacyBook = { ...target }; delete legacyBook.bookId;
            legacy.file('manifest.json', JSON.stringify({ ...manifest, version: 1, books: [legacyBook] }));
            const legacyBlob = await legacy.generateAsync({ type: 'blob' });
            const v1 = [await restoreLibraryVolume(bookshelf.db, legacyBlob), await restoreLibraryVolume(bookshelf.db, legacyBlob)];
            corrupted.file(`books/${target.id}`, 'bad content');
            const rejected = await restoreLibraryVolume(bookshelf.db, await corrupted.generateAsync({ type: 'blob' }));
            return { reports, contents, newer, before, after, conflict: [conflict.added, conflict.skipped, conflict.failed.length], v1: v1.map(r => [r.added, r.skipped, r.failed.length]), rejected: rejected.failed.length };
        }, bytes);
        assert.equal(restored.reports.reduce((total, report) => total + report.added, 0), 2);
        assert.equal(restored.reports.reduce((total, report) => total + report.skipped, 0), 2);
        assert.ok(restored.reports.every(report => !report.failed.length));
        assert.deepEqual([restored.newer.added, restored.newer.skipped], [0, 2], 'separate exports of the same books must keep identity');
        assert.deepEqual(restored.contents.sort((a, b) => a[2].localeCompare(b[2])), [
            ['same.txt', 'original one', '4', '[{"id":"synthetic-4"}]'], ['same.txt', 'original one', '7', '[{"id":"synthetic-7"}]'],
        ]);
        assert.equal(restored.rejected, 1);
        assert.deepEqual(restored.conflict, [0, 0, 1]);
        assert.deepEqual(restored.after, restored.before, 'a valid conflict must not replace original, progress or bookmarks');
        assert.deepEqual(restored.v1, [[1, 0, 0], [0, 1, 0]]);
        const textNames = await from.evaluate(async () => {
            const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
            const { exportLibraryVolumes, restoreLibraryVolume } = await import('/client/src/modules/bookshelf/library-backup.js');
            const { writeBookProgress, readBookProgress } = await import('/client/src/core/book-progress.js');
            const name = 'README';
            const id = 'book:' + 'f'.repeat(32);
            await bookshelf.db.putBook(id, new File(['read me'], name, {type:'text/plain'}));
            writeBookProgress(id, 'bookmarks', '[{"id":"readme"}]');
            const { value: { blob } } = await exportLibraryVolumes(bookshelf.db).next();
            await bookshelf.db.removeBook(id);
            const restored = await restoreLibraryVolume(bookshelf.db, blob);
            const repeated = await restoreLibraryVolume(bookshelf.db, blob);
            const original = await bookshelf.db.getOriginalBook(id);
            return [restored.added, restored.failed.length, repeated.skipped, original.data.name, await original.data.text(), readBookProgress(id,'bookmarks')];
        });
        assert.deepEqual(textNames, [1,0,3,'README','read me','[{"id":"readme"}]']);
        const preflight = await from.evaluate(async () => {
            const { exportLibraryVolumes } = await import('/client/src/modules/bookshelf/library-backup.js');
            let reads = 0;
            const small = Array.from({ length: 256 }, (_, i) => ({ name: String(i), displayName: i + '.txt', size: 1 }));
            const db = { listBackupBooks: async () => [...small, { name: 'large', displayName: 'too-big.epub', size: 128 * 1024 * 1024 + 1 }],
                getOriginalBook: async () => { reads++; throw Error('should not read any original'); } };
            try { await exportLibraryVolumes(db).next(); return { reads, error: '' }; } catch (e) { return { reads, error: e.message }; }
        });
        assert.equal(preflight.reads, 0);
        assert.match(preflight.error, /too-big\.epub.*128 MiB/);
        // Use actual production buttons to restore the archive, open a book and download a fresh backup.
        const ui = await browser.newPage();
        try {
            await ui.goto(productionURL + '/reader/');
            const changelog = ui.locator('.changelog-popup');
            await ui.waitForSelector('#library-backup-controls button', { state: 'attached' });
            if (await changelog.isVisible()) { await ui.keyboard.press('Escape'); await changelog.waitFor({ state: 'hidden' }); }
            const controls = ui.locator('#library-backup-controls');
            const dialog = ui.locator('.library-backup-dialog');
            async function restoreArchive(snapshot, summary) {
                await ui.locator('#setting-btn').click();
                await ui.locator('#setting-tab-general').click();
                const chooser = ui.waitForEvent('filechooser');
                await controls.locator('button').nth(1).click();
                await (await chooser).setFiles({ name: 'books.zip', mimeType: 'application/zip', buffer: Buffer.from(snapshot) });
                await dialog.getByRole('status').getByText(summary).waitFor();
                await dialog.locator('button').first().click();
                await dialog.waitFor({ state: 'detached' });
                await ui.locator('#settings-close').click();
            }
            await restoreArchive(bytes[0], /(?:Added|新增) 2.*(?:Skipped|跳过) 0/i);
            await restoreArchive(bytes[1], /(?:Skipped|跳过) 2.*(?:unchanged|保持不变)/i);
            const bookId = 'book:' + 'a'.repeat(32);
            const keys = ['line', 'position', 'bookmarks'].map(field => 'simplereader:book:' + encodeURIComponent(bookId) + ':' + field);
            const book = ui.locator(`.book[data-book-id="${bookId}"]`);
            const readState = () => ui.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
            const saved = await readState();
            assert.equal(saved[0], '7');
            assert.match(saved[1], /"line":7/);
            assert.match(saved[2], /synthetic-7/);
            // Create the same storage values as clearing reading data without removing the book.
            await ui.evaluate(keys => keys.forEach(key => localStorage.setItem(key, '')), keys);
            await restoreArchive(bytes[0], /(?:Skipped|跳过) 2.*(?:unchanged|保持不变)/i);
            assert.deepEqual(await readState(), ['', '', ''], 'an existing book keeps the cleared state');

            await book.locator('.cover-container').hover();
            await book.locator('.delete-btn').click();
            await book.waitFor({ state: 'detached' });
            assert.deepEqual(await readState(), ['', '', '']);
            await restoreArchive(bytes[0], /(?:Added|新增) 1.*(?:Skipped|跳过) 1/i);
            await book.waitFor();
            assert.deepEqual(await readState(), saved, 'delete then restore should recover saved position and bookmarks');

            await ui.locator('.booklist-remove-all').click();
            await ui.locator('.custom-popup-confirm-btn').click();
            await ui.locator('.book[data-book-id]').first().waitFor({ state: 'detached' });
            assert.deepEqual(await readState(), ['', '', '']);
            await restoreArchive(bytes[0], /(?:Added|新增) 2.*(?:Skipped|跳过) 0/i);
            await book.waitFor();
            assert.deepEqual(await readState(), saved, 'clear shelf then restore should recover saved position and bookmarks');
            await ui.locator('.book[data-book-id]').nth(1).waitFor();
            await ui.locator('#setting-btn').click();
            await ui.locator('#setting-tab-general').click();
            await controls.locator('button').first().click();
            const download = ui.waitForEvent('download');
            await dialog.locator('a[download]').click();
            const received = await download;
            assert.equal(await received.failure(), null);
            assert.match(received.suggestedFilename(), /library-[a-f0-9]{8}-1-of-1\.zip$/);
            await dialog.locator('button').first().click();
            await ui.locator('#settings-close').click();
            await ui.locator('.book[data-book-id] .cover-container').first().click();
            await ui.locator('#content').getByText(/original one/i).first().waitFor();
        } finally { await ui.close(); }
        console.log('Library backup restores same-name originals and progress across isolated profiles');
    } finally {
        await Promise.all([from.close(), to.close()]);
    }
});
