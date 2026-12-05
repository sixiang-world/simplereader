import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

const marker = '测试正文行';
const paragraph = marker + '这是一段需要连续换行的中文阅读文字，用来检查右边的搜索和书签图标不会压住任何一行。'.repeat(7);
const zip = new JSZip();
zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');
zip.file('book.opf', `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>样本</dc:title></metadata><manifest>
    <item id="text" href="text.xhtml" media-type="application/xhtml+xml"/>
    <item id="second" href="second.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine><itemref idref="text"/><itemref idref="second"/></spine></package>`);
zip.file('text.xhtml', `<html><body><h2>第一节</h2><p>${paragraph}</p></body></html>`);
zip.file('second.xhtml', '<html><body><p>下一节</p></body></html>');
const epub = await zip.generateAsync({ type: 'nodebuffer' });

await withBrowserTest(async ({ browser, productionURL, baseURL }) => {
    const probe = await browser.newPage();
    await probe.goto(baseURL);
    const canSwitch = await probe.evaluate(async () => {
        const { CONST_CONFIG } = await import('/client/src/config/index.js');
        return Object.hasOwn(CONST_CONFIG, 'EPUB_CHAPTER_MODE');
    });
    await probe.close();
    const modes = ['txt', 'chapter', ...(canSwitch ? ['whole'] : [])];

    for (const width of [320, 390]) {
        for (const mode of modes) {
            const page = await browser.newPage({ viewport: { width, height: 700 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
            try {
                await page.goto(productionURL + '/reader/?ui_language=zh&epub_chapter_mode=' + (mode !== 'whole'));
                await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
                const changelog = page.locator('.changelog-popup');
                if (await changelog.isVisible()) {
                    await page.keyboard.press('Escape');
                    await changelog.waitFor({ state: 'hidden' });
                }
                const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#open-reader-files').tap()]);
                await picker.setFiles(mode === 'txt' ? {
                    name: 'gutter.txt', mimeType: 'text/plain', buffer: Buffer.from('第一章\n\n' + paragraph),
                } : { name: 'gutter.epub', mimeType: 'application/epub+zip', buffer: epub });
                const passage = page.locator('#content p').getByText(marker, { exact: false });
                await passage.waitFor();
                await page.locator('#reader-search-button').waitFor();
                const actual = await passage.evaluate(el => {
                    el.scrollIntoView({ block: 'start' });
                    const range = document.createRange();
                    range.selectNodeContents(el);
                    const toolbar = document.getElementById('main-btn-wrapper').getBoundingClientRect();
                    const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
                    return {
                        viewport: innerWidth,
                        scrollWidth: document.documentElement.scrollWidth,
                        isChapter: document.documentElement.hasAttribute('data-reader-epub-menu'),
                        toolLeft: toolbar.left,
                        textRight: Math.max(...rects.map(rect => rect.right)),
                        lineCount: rects.length,
                        lineWidth: Math.max(...rects.map(rect => rect.width)),
                        intersectsHeight: rects.some(rect => rect.bottom > toolbar.top && rect.top < toolbar.bottom),
                    };
                });
                assert.equal(actual.viewport, width);
                assert.equal(actual.scrollWidth, width);
                assert.equal(actual.isChapter, mode === 'chapter');
                assert.ok(actual.intersectsHeight, 'fixture must exercise text next to the toolbar');
                assert.ok(actual.lineCount > 2 && actual.lineWidth >= 120, JSON.stringify(actual));
                assert.ok(actual.textRight + 2 <= actual.toolLeft, JSON.stringify(actual));
                console.log(`${width}px ${mode}: text ends at ${actual.textRight.toFixed(1)} before toolbar at ${actual.toolLeft.toFixed(1)}`);
            } finally { await page.close(); }
        }
    }
    if (!canSwitch) console.log('Standalone UI tree has only chapter EPUB; integrated tree exercises whole-book EPUB as well');
});
