import { withBrowserTest } from "./helpers/browser.mjs";
import { assertSettingsLanguageKeyboard } from "./helpers/settings-language-keyboard.mjs";

await withBrowserTest(assertSettingsLanguageKeyboard);
