import { withBrowserTest } from "./helpers/browser.mjs";
import { assertBookInfoViewport } from "./helpers/bookshelf-info-viewport.mjs";

await withBrowserTest(async ({ browser, productionURL }) => {
    await assertBookInfoViewport({ browser, baseURL: productionURL });
    await assertBookInfoViewport({ browser, baseURL: productionURL, touch: true });
    console.log("Bookshelf details Chromium: real touch at 390px opens and closes the disclosure");
});
