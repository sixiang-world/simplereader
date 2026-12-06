import { withBrowserTest } from "./helpers/browser.mjs";
import { assertReaderFullProgress } from "./helpers/reader-full-progress.mjs";

await withBrowserTest(assertReaderFullProgress);
