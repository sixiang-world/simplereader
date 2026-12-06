import { withBrowserTest } from "./helpers/browser.mjs";
import { assertBookshelfTextScale } from "./helpers/bookshelf-text-scale.mjs";

await withBrowserTest(({ browser, productionURL }) => assertBookshelfTextScale({ browser, baseURL: productionURL }));
