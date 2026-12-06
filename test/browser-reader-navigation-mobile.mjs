import { waitForHit } from './helpers/search-hit.mjs';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

async function createBook() {
    const zip = new JSZip();
    zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>');
    zip.file('OPS/book.opf', `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Quiet fixture</dc:title></metadata><manifest>
        <item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
        <item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
        <item id="two" href="part0002.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>`);
    zip.file('OPS/nav.xhtml', '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="one.xhtml">First chapter</a></li></ol></nav></body></html>');
    zip.file('OPS/one.xhtml', '<html><body><h2>First chapter</h2><p>A familiar paper reading panel.</p></body></html>');
    zip.file('OPS/part0002.xhtml', '<html><body><p>Second chapter smartphone needle.</p></body></html>');
    return zip.generateAsync({ type: 'nodebuffer' });
}

await withBrowserTest(async ({ browser, productionURL }) => {
    const page = await browser.newPage({
        viewport: { width: 390, height: 620 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: 'light',
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    // Simulate an offline install failure in this isolated profile, not in deployment.
    await page.addInitScript(() => {
        navigator.serviceWorker.register = async () => { throw new Error('isolated offline setup failure'); };
    });
    async function fits(element, targetHeight = 0) {
        const rect = await element.boundingBox();
        assert.ok(rect && rect.x >= -1 && rect.x + rect.width <= 391 && rect.y >= -1 && rect.y + rect.height <= 621, JSON.stringify(rect));
        assert.ok(rect.height >= targetHeight, JSON.stringify(rect));
    }
    async function separatedOnShelf() {
        const [logo, chooser] = await Promise.all([
            page.locator('#dropzone-img').boundingBox(), page.locator('#open-reader-files').boundingBox(),
        ]);
        assert.ok(logo && chooser && chooser.y >= logo.y + logo.height + 2, "import label overlaps the logo");
        await fits(chooserButton, 44);
    }
    async function noHorizontalOverflow() {
        assert.deepEqual(await page.evaluate(() => [
            document.documentElement.clientWidth, document.documentElement.scrollWidth, document.body.scrollWidth
        ]), [390, 390, 390]);
    }
    const management = page.locator('#library-management');
    const chooserButton = page.locator('#open-reader-files');
    const navButton = page.locator('#reader-navigation');
    const chapters = page.locator('.epub-chapter-nav');
    const bookmarks = page.locator('#reader-bookmarks');
    try {
        await page.goto(productionURL + '/reader/?ui_language=en&epub_chapter_mode=true');
        await page.waitForFunction(() => document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
        const changelog = page.locator('.changelog-popup');
        if (await changelog.isVisible()) await page.keyboard.press('Escape');
        await page.locator('#reader-offline-status[data-offline-state=failed]').waitFor({ state: 'attached' });
        await noHorizontalOverflow();
        await separatedOnShelf();
        assert.equal(await management.isVisible(), false);
        assert.equal(await page.locator('#reader-offline-status').isVisible(), false);
        assert.equal(await page.getByRole('button', { name: 'Library management' }).count(), 0);
        const manage = page.getByRole('button', { name: 'Settings', exact: true });
        await fits(manage, 44);
        await manage.tap();
        await page.getByRole("button", { name: "General", exact: true }).tap();
        const offlineFooter = page.locator('#general > #settings-backup-migration + #reader-offline-status:last-child[role="status"]');
        await offlineFooter.getByText(/offline/i).waitFor();
        await offlineFooter.scrollIntoViewIfNeeded();
        await fits(offlineFooter);
        assert.equal(await management.locator('#reader-offline-status').count(), 0);
        assert.equal(await management.getByRole('button', { name: /Export library/i }).isVisible(), true);
        assert.equal(await management.getByRole('button', { name: /Restore library/i }).isVisible(), true);
        const closeSettings = page.locator('#settings-close');
        await closeSettings.focus();
        for (const direction of ['Tab', 'Shift+Tab']) {
            for (let step = 0; step < 30; step++) {
                await page.keyboard.press(direction);
                assert.ok(await page.evaluate(() => document.querySelector('#settings-menu').contains(document.activeElement)),
                    'scrolling to the next keyboard target must not blur the modal');
            }
        }
        await closeSettings.tap();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'setting-btn');

        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), chooserButton.tap()]);
        await chooser.setFiles({ name: 'quiet.epub', mimeType: 'application/epub+zip', buffer: await createBook() });
        const content = page.locator('#content');
        await content.getByText('A familiar paper reading panel.').waitFor();
        await navButton.waitFor();
        await noHorizontalOverflow();
        assert.equal(await page.locator('#toc-content button, #toc-content a').count(), 0);
        assert.equal(await chapters.locator('button').count(), 0, 'contents should not be built before opening the panel');
        assert.equal(await bookmarks.getByText('Bookmarks', { exact: true }).isVisible(), false);
        await fits(navButton, 44);
        await navButton.tap();
        const popover = bookmarks.locator('.reader-navigation-panel');
        await fits(popover);
        const [panelBox, toolBox] = await Promise.all([popover.boundingBox(), navButton.boundingBox()]);
        assert.ok(panelBox.x + panelBox.width + 2 <= toolBox.x, "navigation overlaps toolbar");
        assert.equal(await page.getByRole('tooltip', { name: 'Reading navigation' }).isVisible(), false);
        const section = chapters.getByRole('button', { name: 'Section 2' });
        await fits(section, 44);
        assert.equal(await chapters.getByText(/\.xhtml?/).count(), 0);
        await section.tap();
        await content.getByText('Second chapter smartphone needle.').waitFor();
        await chapters.locator('button').first().waitFor({ state: 'detached' });

        const searchButton = page.locator('#reader-search-button');
        await fits(searchButton, 44);
        await searchButton.tap();
        const search = page.locator('#searchDlg');
        await fits(search);
        await search.locator('input[type=text]').fill('needle');
        await search.locator('.search-down').tap();
        await waitForHit(page, 'needle');
        await search.locator('.close-btn').tap();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'reader-search-button');

        await page.locator('#darkmode-toggle-btn label').tap();
        await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
        await navButton.tap();
        await bookmarks.getByRole('button', { name: 'Bookmark this position' }).tap();
        await bookmarks.getByRole('status').getByText('Bookmark added').waitFor();
        const panelColor = await page.locator('.reader-navigation-panel').evaluate(el =>
            [getComputedStyle(el).backgroundColor, getComputedStyle(document.body).backgroundColor]);
        assert.equal(panelColor[0], panelColor[1]);
        await noHorizontalOverflow();
        await navButton.tap();
        await page.locator('#bookshelf-btn').tap();
        await page.locator('.book[data-filename="quiet.epub"]').waitFor();
        await separatedOnShelf();
        await noHorizontalOverflow();
        assert.deepEqual(errors, []);
        console.log('390px touch: choose file, compact EPUB contents and bookmarks, search, quiet offline status, dark paper and no overflow');
    } finally { await page.close(); }
});
