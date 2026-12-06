import assert from 'node:assert/strict';
import { withBrowserTest } from './helpers/browser.mjs';

const fixture = Array.from({ length: 12 }, (_, chapter) => [
    `第${chapter + 1}章 合成章节 ${chapter + 1}`, '',
    ...Array.from({ length: 40 }, (_, line) => `这里是第${chapter + 1}章正文段落${line}。重复的阅读文本用于验证分页与续读不受字号影响。`)
]).flat().join('\r\n');
const filename = 'txt-position-fixture.txt';

await withBrowserTest(async ({ browser, baseURL }) => {
    const page = await browser.newPage({ viewport: { width: 900, height: 590 } });
    page.setDefaultTimeout(12000);
    const warnings = [];
    page.on('console', message => {
        if (message.type() === 'error' || /error|fail/i.test(message.text())) warnings.push(message.text());
    });
    page.on('pageerror', error => warnings.push(error.message));
    async function visit(path = '') {
        await page.goto(baseURL + '/' + path);
        await page.waitForFunction(async () => {
            const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
            return bookshelf.enabled && document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text');
        });
        const changelog = page.locator('.changelog-popup');
        if (await changelog.isVisible()) { await page.keyboard.press('Escape'); await changelog.waitFor({ state: 'hidden' }); }
    }
    async function state(bookId) {
        return page.evaluate(async id => {
            const C = await import('/client/src/config/index.js');
            const { readBookProgress } = await import('/client/src/core/book-progress.js');
            const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
            const row = await bookshelf.db.getBook(id);
            const paragraphs = C.VARS.FILE_CONTENT_CHUNKS;
            const index = C.VARS.HISTORY_LINE_NUMBER;
            const visible = document.getElementById('line' + index);
            return { id: C.VARS.BOOK_ID, index, breaks: C.VARS.PAGE_BREAKS, page: C.VARS.CURRENT_PAGE,
                font: document.querySelector('#content p') ? getComputedStyle(document.querySelector('#content p')).fontSize : null,
                offset: visible?.getBoundingClientRect().top,
                content: paragraphs.filter(line => line?.sourcePosition).map(line => line.content).join('\n'),
                marker: row?.txt_position_version, original: await row?.data.text(),
                anchor: readBookProgress(id, 'position'), line: readBookProgress(id, 'line') };
        }, bookId);
    }
    async function openBook(bookId) {
        const visible = page.locator('#content');
        const cover = page.locator(`.bookshelf [data-book-id="${bookId}"] .cover-container`);
        await page.evaluate(async expected => {
            const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
            const original = bookshelf.openBook;
            window.txtResumeOpen = null;
            bookshelf.openBook = function (id, ...args) {
                const opening = original.call(this, id, ...args);
                if (id === expected) {
                    bookshelf.openBook = original;
                    window.txtResumeOpen = opening;
                }
                return opening;
            };
        }, bookId);
        await cover.click();
        // The old cache marker and BOOK_ID can both be present while the
        // current parse is still waiting on its Worker. Await the promise
        // started by the actual shelf click, not the previous cache entry.
        await page.waitForFunction(() => window.txtResumeOpen !== null);
        const opened = await page.evaluate(() => window.txtResumeOpen);
        assert.equal(opened, true, 'the selected TXT book finished opening');
        await visible.waitFor();
        const ready = await page.evaluate(async id => {
            const C = await import('/client/src/config/index.js');
            const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
            return C.VARS.BOOK_ID === id && (await bookshelf.db.getBook(id))?.txt_position_version === 1;
        }, bookId);
        if (ready) return;
        throw Error('expected the TXT cache to commit for ' + bookId + ' / ' +
            JSON.stringify(await page.evaluate(async id => {
                const C = await import('/client/src/config/index.js');
                const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
                const row = await bookshelf.db.getBook(id);
                return { name: C.VARS.FILENAME, active: C.VARS.BOOK_ID, cached: row?.txt_position_version, processed: row?.processed,
                    anchors: C.VARS.FILE_CONTENT_CHUNKS.filter(x => x?.sourcePosition).length, shelf: (await bookshelf.db.getBookList()).map(x => x.name) };
            }, bookId)) + '\n' + warnings.join('\n'));
    }
    try {
        // Seed a synthetic legacy book with a v3 derived cache from a normal parse,
        // then strip only the newly introduced fields to simulate old disk data.
        await visit();
        const legacy = await page.evaluate(async ({ fixture, filename }) => {
            const C = await import('/client/src/config/index.js');
            const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
            const { clearBookProgress } = await import('/client/src/core/book-progress.js');
            await bookshelf.db.putBook(filename, new File([fixture], filename, { type: 'text/plain' }));
            if (!await bookshelf.openBook(filename)) throw Error('seed book did not open');
            const row = await bookshelf.db.getBook(filename);
            const target = C.VARS.FILE_CONTENT_CHUNKS.findIndex(line => line.sourcePosition?.line === 227);
            if (target <= 0) throw Error('fixture paragraph not found');
            const staleWorkerResult = row.file_content_chunks.map(({ sourcePosition: _, ...line }) => line);
            await bookshelf.db.updateProcessedBook(filename, { ...row, file_content_chunks: staleWorkerResult,
                txt_position_version: undefined, txt_position_has_source: undefined }, row.originalRevision);
            clearBookProgress(filename);
            const key = 'simplereader:book:' + encodeURIComponent(filename) + ':';
            for (const field of ['line', 'position']) localStorage.removeItem(key + field);
            localStorage.setItem(filename, String(target));
            localStorage.removeItem('STR-Filename');
            return target;
        }, { fixture, filename });
        await visit();
        await openBook(filename);
        const standard = await state(filename);
        assert.equal(standard.original, fixture);
        assert.equal(standard.marker, 1);
        assert.equal(standard.index, legacy);
        assert.equal(standard.line, String(legacy));
        assert.equal(JSON.parse(standard.anchor).line, 227);
        assert.ok(standard.offset >= -10 && standard.offset <= 160, `legacy resume should place the paragraph on-screen, top=${standard.offset}`);

        await page.evaluate(() => localStorage.removeItem('STR-Filename'));
        await visit('?no-pagebreak-on-title&p_fontSize=2em');
        await openBook(filename);
        const repaginated = await state(filename);
        assert.equal(repaginated.anchor, standard.anchor);
        assert.equal(repaginated.line, standard.line);
        assert.equal(repaginated.content, standard.content);
        assert.equal(repaginated.original, standard.original);
        assert.notDeepEqual(repaginated.breaks, standard.breaks, 'title toggle must actually change the selected page boundaries');
        assert.notEqual(repaginated.font, standard.font, 'font override must actually change the rendered paragraph font');
        assert.ok(repaginated.offset >= -10 && repaginated.offset <= 160, `repagination should keep the target paragraph on-screen, top=${repaginated.offset}`);

        // The user's real TOC click and wheel update position; mounting alone did not.
        const chapter = page.locator('#toc-list span').filter({ hasText: '合成章节 7' }).first();
        await chapter.click();
        await page.waitForFunction(key => JSON.parse(localStorage.getItem(key) || 'null')?.line === 252,
            'simplereader:book:' + encodeURIComponent(filename) + ':position');
        const reading = await state(filename);
        const content = page.locator('#content');
        const area = await content.boundingBox();
        await page.mouse.move(area.x + area.width / 2, 350);
        await page.mouse.wheel(0, 550);
        await page.waitForFunction(({ key, anchor }) => !!localStorage.getItem(key) && localStorage.getItem(key) !== anchor,
            { key: 'simplereader:book:' + encodeURIComponent(filename) + ':position', anchor: reading.anchor });

        // Clear an old key's progress but leave the legacy history value present.
        await page.evaluate(async id => {
            const { clearBookProgress } = await import('/client/src/core/book-progress.js');
            clearBookProgress(id);
            localStorage.removeItem('STR-Filename');
        }, filename);
        await visit();
        await openBook(filename);
        const cleared = await state(filename);
        assert.equal(cleared.index, 0);
        assert.equal(cleared.line, '');
        assert.equal(cleared.anchor, '');
        assert.equal(await page.evaluate(id => localStorage.getItem(id), filename), String(legacy));

        // LOG has physical lines including blanks and leading spaces, unlike novel TXT.
        const logic = await page.evaluate(async () => {
            const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
            const C = await import('/client/src/config/index.js');
            const { removeHistory } = await import('/client/src/utils/helpers/reader.js');
            const { readBookProgress } = await import('/client/src/core/book-progress.js');
            const id = 'physical-lines.log';
            const text = ['  source line zero', '', '    indented tail', ...Array.from({ length: 505 }, (_, i) => 'log row ' + i)].join('\r\n');
            await bookshelf.db.putBook(id, new File([text], id, { type: 'text/plain' }));
            if (!await bookshelf.openBook(id)) throw Error('initial log open failed');
            const empty = [readBookProgress(id, 'line'), readBookProgress(id, 'position')];
            localStorage.setItem(id, '0');
            if (!await bookshelf.openBook(id)) throw Error('opening log at legal line zero failed');
            const zero = JSON.parse(readBookProgress(id, 'position'));
            const lines = C.VARS.FILE_CONTENT_CHUNKS.slice(0, 3).map(l => [l.content, l.sourcePosition.line]);
            const breaks = [...C.VARS.PAGE_BREAKS];
            removeHistory(id);
            await bookshelf.openBook(id);
            return { empty, zero, lines, breaks, cleared: readBookProgress(id, 'position') };
        });
        assert.deepEqual(logic.empty, [null, null]);
        assert.equal(logic.zero.line, 0);
        assert.deepEqual(logic.lines, [['  source line zero', 0], ['', 1], ['    indented tail', 2]]);
        assert.deepEqual(logic.breaks, [0, 500]);
        assert.equal(logic.cleared, '');

        const interruption = await page.evaluate(async () => {
            const C = await import('/client/src/config/index.js');
            const { bookshelf } = await import('/client/src/modules/bookshelf/bookshelf.js');
            const { getHistoryAndSetChapterTitleActive } = await import('/client/src/utils/helpers/reader.js');
            const { readBookProgress, writeBookProgress } = await import('/client/src/core/book-progress.js');
            const { sourceSignature } = await import('/shared/core/text/source-position.js');
            const old = 'cancelled-position.txt';
            const current = 'physical-lines.log';
            await bookshelf.db.putBook(old, new File(['repeated paragraph\nrepeated paragraph\nunique last paragraph'], old, { type: 'text/plain' }));
            await bookshelf.openBook(old);
            const index = C.VARS.FILE_CONTENT_CHUNKS.findIndex(l => l.sourcePosition?.line === 2);
            const unresolved = JSON.stringify({ version: 1, kind: 'txt', line: 999, signature: sourceSignature('repeated paragraph') });
            writeBookProgress(old, 'line', index);
            writeBookProgress(old, 'position', unresolved);
            await bookshelf.openBook(old);
            const after = [C.VARS.HISTORY_LINE_NUMBER, readBookProgress(old, 'position')];

            const key = 'simplereader:book:' + encodeURIComponent(old) + ':position';
            localStorage.removeItem(key);
            let release;
            const controller = new AbortController();
            const pending = getHistoryAndSetChapterTitleActive(() => new Promise(resolve => { release = resolve; }), false, false, controller.signal);
            if (!release) throw Error('old migration did not reach async navigation');
            controller.abort();
            await bookshelf.openBook(current);
            release(0);
            await pending;
            return { index, unresolved, after, cancelledOld: readBookProgress(old, 'position'), current: C.VARS.BOOK_ID, currentPosition: readBookProgress(current, 'position') };
        });
        assert.deepEqual(interruption.after, [interruption.index, interruption.unresolved], 'ambiguous source falls back without replacing the prior anchor');
        assert.equal(interruption.cancelledOld, null);
        assert.equal(interruption.current, 'physical-lines.log');
        assert.equal(interruption.currentPosition, '');
        console.log('TXT legacy cache/paragraph resume, real font and page changes, TOC/wheel, cancellation and LOG physical lines passed');
    } finally {
        await page.close();
    }
});
