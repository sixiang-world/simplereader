import { withBrowserTest } from "./helpers/browser.mjs";
import { assertReaderKeyboardSearch } from "./helpers/reader-keyboard-search.mjs";

await withBrowserTest(assertReaderKeyboardSearch);
