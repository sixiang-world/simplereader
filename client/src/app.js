import { PopupManager } from "./components/popup-manager.js";
/**
 * @fileoverview Main application entry point
 * Initializes UI and sets up event listeners for file handling and user interactions
 *
 * @module client/src/app
 * @requires client/src/config/index
 * @requires shared/core/callback/callback-registry
 * @requires client/src/modules/features/bookshelf
 * @requires client/src/modules/features/fontpool
 * @requires client/src/modules/features/settings
 * @requires client/src/modules/features/reader
 * @requires client/src/modules/file/file-handler
 * @requires client/src/modules/components/sidebar-splitview
 * @requires client/src/utils/base
 * @requires client/src/utils/helpers-reader
 * @requires client/src/utils/helpers-ui
 */

import * as CONFIG from "./config/index.js";
import { cbReg } from "../../shared/core/callback/callback-registry.js";
import { initBookshelf } from "./modules/bookshelf/bookshelf.js";
import { initFontpool } from "./modules/font/fontpool.js";
import { initSettings } from "./modules/settings/settings.js";
import { initReader } from "./modules/reader/reader.js";
import { FileHandler } from "./modules/file/file-handler.js";
import { SidebarSplitView } from "./components/sidebar-splitview.js";
import { registerT2SHook } from "./core/t2s.js";
import { createFrameScheduler, startBackgroundTask, withFontDeadline } from "./core/background-tasks.js";
import { setupOfflineApp } from "./core/offline-app.js";
import { consumeFileLaunchMarker, registerFileLaunch } from "./core/file-launch.js";
import {
    isVariableDefined,
    removeHashbang,
    isEllipsisActive,
    fetchVersionData,
    fetchFontBaselineOffsets,
    debounce,
    requestIdleCallbackPolyfill,
    onReady,
    toBool,
    createStylesheet,
} from "./utils/base.js";
import { setTitle } from "./utils/helpers/reader.js";
import {
    setHelpButton,
    toggleHelpButton,
    setCustomTooltip,
    initUIMode,
    setUIMode,
    updatePaginationCalculations,
    hideDropZone,
    showLoadingScreen,
    hideLoadingScreen,
    resetUI,
    updateVersionData,
    updateGlobalFontBaselineOffsets,
    handleGlobalScrolling,
    getCurrentDisplayLanguage,
} from "./utils/helpers/ui.js";

const openedFromSystemFile = consumeFileLaunchMarker(window.location.href, window.history);
const systemFileLaunch = registerFileLaunch(window.launchQueue, {
    openFiles: openSystemEpubs,
    onError: reportSystemFileLaunchError,
    maxSize: CONFIG.CONST_FILE.MAX_EPUB_FILE_SIZE,
    getGeneration: () => FileHandler.manualLoadGeneration,
});

/*
 * Start application initialization
 */
(async function initializeApp() {
    if (window.consoleTime) console.time("[time] App Initialization");

    /**
     * Polyfill for requestIdleCallback because Safari does not support it
     */
    requestIdleCallbackPolyfill();
    initializeFontStatus();

    /**
     * Fetch version data in the background (non-blocking)
     */
    if (window.consoleTime) console.time("[time][background] Fetch Version Data");
    window.fetchVersionDataPromise = fetchVersionData().then((versionData) => {
        if (window.consoleTime) console.timeEnd("[time][background] Fetch Version Data");
        updateVersionData(versionData);
    });

    /**
     * Fetch font baseline offsets in the background (non-blocking)
     */
    if (window.consoleTime) console.time("[time][background] Fetch Font Baseline Offsets");
    window.fetchFontBaselineOffsetsPromise = fetchFontBaselineOffsets(CONFIG.CONST_FONT.FONT_BASELINE_OFFSET_JSON).then(
        (fontBaselineOffsets) => {
            updateGlobalFontBaselineOffsets(fontBaselineOffsets);
            if (window.consoleTime) console.timeEnd("[time][background] Fetch Font Baseline Offsets");
            return fontBaselineOffsets;
        }
    );

    /**
     * Initialize core UI components after rendering
     */
    console.log(
        `App language is "${CONFIG.RUNTIME_VARS.WEB_LANG}". Respect user language setting is ${CONFIG.RUNTIME_VARS.RESPECT_USER_LANG_SETTING}.`
    );
    if (window.consoleTime) console.time("[time] Initialize Core UI Components");
    updateMetaTags();
    requestIdleCallback(() => {
        setTitle();
        setCustomTooltip();
        initUIMode();
        displayDarkModeToggleButton();
        setHelpButton();
        setupReaderUISplitView();
    });
    if (window.consoleTime) console.timeEnd("[time] Initialize Core UI Components");

    /**
     * Show loading screen if opened as no UI mode
     */
    if (window.consoleTime) console.time("[time] Check No-UI Mode");
    const openedAsNoUI = document.documentElement.getAttribute("openedAsNoUI") === "true";
    if (openedAsNoUI) {
        showLoadingScreen();
    }
    if (window.consoleTime) console.timeEnd("[time] Check No-UI Mode");

    /**
     * Initialize reader, settings, bookshelf and fontpool
     */
    if (window.consoleTime) console.time("[time] Initialize All Modules");

    // Sequential execution of initReader and initSettings
    if (window.consoleTime) console.time("[time][background] Initialize Reader");
    initReader();
    if (window.consoleTime) console.timeEnd("[time][background] Initialize Reader");
    if (window.consoleTime) console.time("[time][background] Initialize Settings");
    initSettings();
    if (window.consoleTime) console.timeEnd("[time][background] Initialize Settings");

    // Register the T2S (Traditional→Simplified Chinese) hook.
    // Read the effective runtime settings, including memory-only URL/preset
    // overrides, on every invocation instead of reading stale persistence.
    registerT2SHook(() => ({
        enabled: CONFIG.CONST_CONFIG.T2S_ENABLED,
    }));

    // Parallel execution of initBookshelf & initFontpool
    if (window.consoleTime) console.time("[time][background] Initialize Bookshelf");
    if (window.consoleTime) console.time("[time][background] Initialize Fontpool");
    await Promise.all([
        initBookshelf(!openedAsNoUI, () => !openedFromSystemFile && !systemFileLaunch.hasFiles).then(() => {
            if (window.consoleTime) console.timeEnd("[time][background] Initialize Bookshelf");
        }),
        initFontpool().then(() => {
            if (window.consoleTime) console.timeEnd("[time][background] Initialize Fontpool");
        }),
    ]);

    // All font/cover listeners are now registered. Fonts must never delay
    // reader/settings/bookshelf readiness; fallback CSS fonts remain usable.
    window.backgroundFontsPromise = startBackgroundTask(loadFontsInBackground, (error) => {
        console.warn("[font] Background loading failed:", error);
    });

    if (window.consoleTime) console.timeEnd("[time] Initialize All Modules");

    /**
     * Set up the dropzone text after all modules are initialized
     */
    setupDropzoneText();
    await setupExtensionMessageListener();

    /**
     * Hide loading screen and don't show bookshelf trigger button
     */
    if (!openedAsNoUI) {
        hideLoadingScreen(false);
    }

    if (window.consoleTime) console.timeEnd("[time] App Initialization");
    systemFileLaunch.ready();
})().catch(error => {
    systemFileLaunch.fail();
    console.error("Reader initialization failed", error);
});

const SYSTEM_EPUB_MESSAGES = {
    zh: {
        read: "无法从系统读取文件。请确认文件仍存在且可访问，或在易笺中手动选择。",
        invalid: "无法打开 EPUB。请确认文件完整，且未受数字版权保护。",
        large: "无法打开 EPUB：文件超过 50 MB。",
        shelf: "无法将 EPUB 保存到书库。请确认未开启匿名模式，再通过文件选择器逐本打开。",
    },
    en: {
        read: "Could not read a file from the system. Make sure it is accessible, or choose the file in SimpleTextReader.",
        invalid: "Could not open EPUB. Check that this is an intact, DRM-free EPUB file.",
        large: "Could not open EPUB: the file is larger than 50 MB.",
        shelf: "Could not save EPUB files to the bookshelf. Check anonymous mode or open the files individually.",
    },
};

function reportSystemFileLaunchError(reason, name) {
    const messages = SYSTEM_EPUB_MESSAGES[getCurrentDisplayLanguage()] || SYSTEM_EPUB_MESSAGES.en;
    const label = typeof name === "string" && name.trim() ? `「${name.slice(0, 120)}」` : "";
    PopupManager.showNotification({
        iconName: "ERROR", iconColor: "error", timer: 5000,
        text: `${messages[reason] || messages.invalid}${label ? ` ${label}` : ""}`,
    });
}

async function openSystemEpubs(files, multiple) {
    if (!multiple) {
        const [file] = files;
        try { await FileHandler.openLaunchedEpub(file); }
        catch (error) { if (error?.name !== "AbortError") reportSystemFileLaunchError("invalid", file.name); }
        return;
    }
    // As with multi-selection in the picker, a batch adds books to the
    // bookshelf without hijacking the page currently displayed.
    const books = [];
    for (const file of files) {
        try {
            await FileHandler.checkLaunchedEpub(file);
            books.push({ file, isEpub: true });
        } catch { reportSystemFileLaunchError("invalid", file.name); }
    }
    if (!books.length) return;
    const { added = [], failed = [], unavailable = true } = await cbReg.go("importBooksToShelf", {
        books, isFromLocal: true, isOnServer: false,
    });
    if (unavailable) { reportSystemFileLaunchError("shelf"); return; }
    for (const name of failed) reportSystemFileLaunchError("shelf", name);
    if (added.length) {
        const text = getCurrentDisplayLanguage() === "zh"
            ? `已将 ${added.length} 本 EPUB 加入书库。` : `Added ${added.length} EPUB file(s) to the bookshelf.`;
        PopupManager.showNotification({ iconName: "BOOK", text });
    }
}

/**
 * Handle DOMContentLoaded tasks
 */
onReady(() => {
    if (window.consoleTime) console.time("[time] DOMContentLoaded Tasks");

    /**
     * Set up event listeners
     */
    if (window.consoleTime) console.time("[time] Setup Event Listeners");
    setupDarkModeToggleListener();
    setupDropzoneListeners();
    startBackgroundTask(() => setupOfflineApp(document.getElementById("reader-offline-status")));
    setupUIEventListeners();
    if (window.consoleTime) console.timeEnd("[time] Setup Event Listeners");

    /**
     * Remove hashbang from URL
     */
    if (window.consoleTime) console.time("[time] Remove Hashbang");
    // The older hash cleanup also drops every query parameter. For a system
    // launch we already removed only its private marker, so preserve the rest.
    if (!openedFromSystemFile) removeHashbang();
    //Listen for hash changes and remove the hashbang immediately
    $(window).on("hashchange popstate", removeHashbang);
    if (window.consoleTime) console.timeEnd("[time] Remove Hashbang");

    if (window.consoleTime) console.timeEnd("[time] DOMContentLoaded Tasks");
});

/** Publish synchronous metadata before settings builds its font selectors. */
function initializeFontStatus() {
    // Define fonts
    window.localFonts = CONFIG.CONST_FONT.APP_FONTS.filter((font) => !font.isSplitFont).map((font) => font.en);
    window.localCSSFonts = CONFIG.CONST_FONT.APP_FONTS.filter((font) => font.isSplitFont).map((font) => font.en);
    window.remoteFonts = CONFIG.CONST_FONT.REMOTE_FONTS.filter((font) => !font.isSplitFont).map((font) => font.en);
    window.remoteCSSFonts = CONFIG.CONST_FONT.REMOTE_FONTS.filter((font) => font.isSplitFont).map((font) => font.en);
    const allSingleFonts = [...window.localFonts, ...window.remoteFonts];
    const allCSSFonts = [...window.localCSSFonts, ...window.remoteCSSFonts];
    const allFonts = [...allSingleFonts, ...allCSSFonts];

    // Global font status tracker
    window.FONT_STATUS = {}; // Stores: { "font-name": "loading" | "loaded" | "failed" }

    // Initialize all fonts as "loading"
    allFonts.forEach((font) => (window.FONT_STATUS[font] = "loading"));
}

/**
 * Load fonts in the background
 */
async function loadFontsInBackground() {
    const notifyFontChange = createFrameScheduler(() => {
        cbReg.go("updateFontBaselineOffsets").catch((error) => console.warn("[font] Baseline refresh failed:", error));
    });
    const allSingleFonts = [...window.localFonts, ...window.remoteFonts];
    const allCSSFonts = [...window.localCSSFonts, ...window.remoteCSSFonts];

    // Get all split font CSS file paths
    const splitFontCSSFiles = [
        ...window.localCSSFonts.map((font) => `./client/fonts/local-${font}.css`),
        ...window.remoteCSSFonts.map((font) => `./client/fonts/remote-${font}.css`),
    ];

    // Load all fonts in the background
    await Promise.allSettled([
        // Load split font CSS files
        Promise.allSettled(
            splitFontCSSFiles.map(async (href, index) => {
                const font = allCSSFonts[index];
                try {
                    const res = await fetch(href, { signal: AbortSignal.timeout(10000) });
                    if (res.ok) {
                        createStylesheet(href);
                        window.FONT_STATUS[font] = "loaded";
                        _finalizeSingleFontLoading(font);
                    } else {
                        window.FONT_STATUS[font] = "failed";
                        console.warn(`[FAILED] "${font}" failed to load`);
                    }
                } catch (e) {
                    window.FONT_STATUS[font] = "failed";
                    console.warn(`[FAILED] "${font}" failed to load`, e);
                }
            })
        ),

        // Load single file fonts
        Promise.allSettled(
            allSingleFonts.map(async (font) => {
                if (window.consoleTime) console.time(`[time][background] Load Font "${font}"`);

                try {
                    await withFontDeadline(document.fonts.load(`12px ${font}`));
                    window.FONT_STATUS[font] = "loaded";
                    _finalizeSingleFontLoading(font);
                } catch (e) {
                    // Single-file local-only fonts (e.g. fzskbxk which relies
                    // on the user having 方正宋刻本秀楷 installed) have no
                    // url() in their @font-face; when the font is absent
                    // document.fonts.load() rejects with a NetworkError.
                    // This is an expected, non-fatal case — the font simply
                    // isn't available — so we log at debug level instead of
                    // warning, which would otherwise look like a real failure.
                    window.FONT_STATUS[font] = "failed";
                    if (window.console?.debug) {
                        console.debug(`[font] "${font}" not available locally`, e?.message || "");
                    }
                } finally {
                    if (window.consoleTime) console.timeEnd(`[time][background] Load Font "${font}"`);
                }
            })
        ),
    ]);

    // Now wait for full loading confirmation
    console.log("Final font status:", window.FONT_STATUS);
    notifyFontChange();

    /**
     * Finalizes font loading status and updates the UI accordingly.
     * @param {string} font - The font to finalize.
     */
    function _finalizeSingleFontLoading(font) {
        if (window.FONT_STATUS[font] !== "failed") {
            // Remove loading indicators
            document.querySelectorAll(`option[value="${font}"], li[rel="${font}"]`).forEach((el) => {
                // Reset data-status attributes
                el.setAttribute("data-status", "");
                el.removeAttribute("data-status");

                // If it's an <li>, check for .option-actions and remove loading-button
                if (el.matches("li[rel]")) {
                    el.querySelectorAll(".option-actions").forEach((optionAction) => {
                        if (optionAction.querySelector(".option-action.loading-button")) {
                            optionAction.remove();
                        }
                    });
                }
            });

            // Switch to full UI font
            // if (font === "wenkai") {
            //     _switchToFullUIFont();
            // }

            // Trigger custom event
            notifyFontChange();
        }

        // console.log(`"${font}" is fully loaded`);
    }

    /**
     * Switch the UI font from the subset version to the full version dynamically
     */
    function _switchToFullUIFont() {
        console.log("[INFO] Switching UI font to full version...");

        // Firefox-specific fix: Temporarily hide text to prevent multiple flashes
        const isFirefox = navigator.userAgent.includes("Firefox");
        if (isFirefox) {
            document.body.style.visibility = "hidden"; // Hide text to prevent flash
        }

        // Inject new @font-face rule for full UI font
        const newFontFaceRule = `
            @font-face {
                font-family: "ui";
                src: local("霞鹜文楷 屏幕阅读版"), local("霞鹜文楷 GB 屏幕阅读版"), local("LXGW WenKai Screen"),
                    local("LXGW WenKai GB Screen"), url(/client/fonts/LXGWWenKaiScreen.woff2) format("woff2");
                font-display: swap;
            }
        `;
        document.styleSheets[0].insertRule(newFontFaceRule, document.styleSheets[0].cssRules.length);

        // Slight delay to let rendering stabilize before forcing the font switch
        requestAnimationFrame(() => {
            setTimeout(() => {
                document.body.style.fontFamily = "ui"; // Apply full font

                if (isFirefox) {
                    setTimeout(() => {
                        document.body.style.visibility = "visible"; // Restore text
                    }, 50); // Delay un-hiding to ensure stability
                }

                console.log("[INFO] UI font switched successfully.");

                // // Optional: Remove old subset font rule AFTER transition
                // setTimeout(() => {
                //     const existingRules = getStylesheet().cssRules;
                //     for (let i = 0; i < existingRules.length; i++) {
                //         if (existingRules[i].cssText.includes("font-family: ui")) {
                //             console.log("[INFO] Deleting existing subsetted font rule...");
                //             document.styleSheets[0].deleteRule(i);
                //             break;
                //         }
                //     }
                // }, 500); // Ensure a smooth transition before removing the subset font
            }, 50); // Small delay before applying font to prevent flickering
        });
    }
}

/**
 * Handle window resize events for TOC UI updates
 */
window.addEventListener(
    "resize",
    debounce(() => {
        const isIncreasing = window.innerWidth >= CONFIG.RUNTIME_VARS.STORE_PREV_WINDOW_WIDTH;
        CONFIG.RUNTIME_VARS.STORE_PREV_WINDOW_WIDTH = window.innerWidth;
        updatePaginationCalculations(isIncreasing);
        cbReg.go("updateFilterBar");
        cbReg.go("footnotes:hide", { passive: true });
    }, 150)
);

/**
 * Prevent dragging of selected text and non-draggable elements
 */
document.addEventListener("dragstart", (e) => {
    if (e.target instanceof Element) {
        if (!e.target.hasAttribute("draggable")) {
            e.preventDefault();
        }
    }
});

/**
 * Handle drag enter events on the dropzone
 */
document.addEventListener("dragenter", () => {
    setOverlayActiveState(true);
});

/**
 * Handle tooltip display for truncated text
 */
document.body.addEventListener("mouseover", (e) => {
    const target = e.target.closest("a");
    if (!target) return;

    if (isEllipsisActive(target)) {
        target.setAttribute("data-title", target.textContent);
    } else {
        target.removeAttribute("data-title");
    }
});

/**
 * Handle global scroll events to hide tooltips and footnotes
 */
window.addEventListener(
    "scroll",
    () =>
        handleGlobalScrolling({
            isScrolling: true,
            delay: 150,
            destroy: true,
        }),
    { capture: true }
);

/**
 * Update Open Graph meta tags dynamically
 */
function updateMetaTags() {
    const updateMetaTag = (id, content) => {
        const metaTag = document.getElementById(id);
        if (metaTag) {
            metaTag.setAttribute("content", content);
        }
    };

    const currentUrl = window.location.href;
    updateMetaTag("og-title", CONFIG.RUNTIME_VARS.STYLE.ui_title);
    updateMetaTag("og-description", CONFIG.RUNTIME_VARS.STYLE.ui_description);
    updateMetaTag("og-url", currentUrl);
    updateMetaTag("og-image", new URL("/client/images/icon.png", currentUrl).href);
}

/**
 * Set up the dropzone text
 */
function setupDropzoneText() {
    const dropzoneText = CONFIG.DOM_ELEMENT.DROPZONE_TEXT;
    if (isVariableDefined(dropzoneText)) {
        dropzoneText.classList.remove(
            "dropzone-text-loading-text",
            "dropzone-text-loading-text-1",
            "dropzone-text-loading-text-2",
            "dropzone-text-loading-text-3",
            "dropzone-text-loading-text-4"
        );
        dropzoneText.classList.add("dropzone-text-text");
    }
}

/**
 * Set up event listeners for drag and drop functionality
 */
function setupDropzoneListeners() {
    const dropzone = CONFIG.DOM_ELEMENT.DROPZONE;
    const overlay = CONFIG.DOM_ELEMENT.DROPZONE_OVERLAY;
    if (isVariableDefined(dropzone) && isVariableDefined(overlay)) {
        // Double click to open file selector
        dropzone.addEventListener("dblclick", event => {
            if (!event.target.closest("button, dialog, a")) openFileSelector();
        });
        const choose = document.getElementById("open-reader-files");
        choose?.addEventListener("click", openFileSelector);
        const refresh = () => {
            const style = getComputedStyle(document.documentElement);
            choose?.setAttribute("aria-label", style.getPropertyValue("--ui_open_reader_files").trim());
            for (const node of document.querySelectorAll("[data-library-label]")) {
                node.textContent = style.getPropertyValue(`--ui_library_${node.dataset.libraryLabel}`).trim();
            }
        };
        new MutationObserver(refresh).observe(document.documentElement, { attributes: true, attributeFilter: ["data-lang"] });
        refresh();

        // Drag and drop events
        window.addEventListener("dragenter", (event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            overlay.classList.add("dragActive");
        });
        overlay.addEventListener("dragover", (event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
        });
        overlay.addEventListener("dragleave", (e) => {
            if (!e.relatedTarget || !overlay.contains(e.relatedTarget)) {
                overlay.classList.remove("dragActive");
            }
        });
        overlay.addEventListener("drop", handleDrop, true);
    }
}

/**
 * Display the dark mode toggle button
 */
function displayDarkModeToggleButton() {
    const darkModeToggleBtn = CONFIG.DOM_ELEMENT.DARK_MODE_ACTUAL_BUTTON;
    if (isVariableDefined(darkModeToggleBtn)) {
        darkModeToggleBtn.style.visibility = "visible";
    }
}

/**
 * Set up dark mode toggle listener
 */
function setupDarkModeToggleListener() {
    const button = CONFIG.DOM_ELEMENT.DARK_MODE_ACTUAL_BUTTON;
    button?.addEventListener("click", () => {
        // A native button handles pointer, Space and Enter through the same activation.
        setUIMode(button.getAttribute("aria-checked") === "true");
    });
}

/**
 * Set up the reader UI splitview
 */
function setupReaderUISplitView() {
    const splitView = new SidebarSplitView({
        container: document.querySelector(CONFIG.CONST_UI.SIDEBAR_SPLITVIEW_CONFIG.elements.container),
        divider: document.querySelector(CONFIG.CONST_UI.SIDEBAR_SPLITVIEW_CONFIG.elements.divider),
        dragTooltip: document.querySelector(CONFIG.CONST_UI.SIDEBAR_SPLITVIEW_CONFIG.elements.dragTooltip),
        toggleButton: document.querySelector(CONFIG.CONST_UI.SIDEBAR_SPLITVIEW_CONFIG.elements.toggleButton),
        storageKey: CONFIG.CONST_UI.SIDEBAR_SPLITVIEW_CONFIG.storageKey,
        sidebarStyle: {
            ...CONFIG.CONST_UI.SIDEBAR_SPLITVIEW_CONFIG.sidebarStyle,
            showSidebar: toBool(localStorage.getItem("show_toc"), false) ?? CONFIG.CONST_CONFIG.SHOW_TOC_AREA,
            dividerTitle: CONFIG.RUNTIME_VARS.STYLE.ui_tooltip_divider,
        },
    });

    // Example: Add a callback to the onResize event
    // splitView.onResize((vw) => {
    //     console.log("onResize", vw);
    // });

    // Example: Update the max width of the sidebar based on the window size
    // window.addEventListener("resize", () => {
    //     const isNarrow = window.innerWidth < 1000;
    //     splitView.setMaxWidth(isNarrow ? 30 : 45);
    // });

    cbReg.add("toggleTOCArea", () => {
        splitView.toggleTOCArea(CONFIG.CONST_CONFIG.SHOW_TOC_AREA);
    });

    // Reveal layout once sidebar width is set
    document.querySelector(CONFIG.CONST_UI.SIDEBAR_SPLITVIEW_CONFIG.elements.outer).style.visibility = "visible";
}

/**
 * Set up event listeners for UI events
 */
function setupUIEventListeners() {
    // Handle resetUI event
    cbReg.add("resetUI", async (e) => {
        const { refreshBookshelf, hardRefresh, sortBookshelf, inFileProcessingCallback } = e;
        await resetUI(refreshBookshelf, hardRefresh, sortBookshelf, inFileProcessingCallback);
    });

    // Handle toggle help button event
    cbReg.add("toggleHelpBtn", () => {
        toggleHelpButton(CONFIG.CONST_CONFIG.SHOW_HELPER_BTN);
    });

}

/**
 * Opens a file selector dialog for choosing text files
 * @param {Event} e - The triggering event
 */
function openFileSelector(e) {
    e.preventDefault();

    // Define the file selector
    const fileSelector = document.createElement("input");
    fileSelector.type = "file";
    fileSelector.accept = CONFIG.CONST_FONT.SUPPORTED_FONT_EXT.concat([CONFIG.CONST_FILE.SUPPORTED_FILE_EXT, ".log", CONFIG.CONST_FILE.SUPPORTED_EPUB_EXT]).join(",");
    fileSelector.multiple = true;

    // Add to DOM to allow events
    document.body.appendChild(fileSelector);

    // Cleanup handler
    let cleanedUp = false;
    const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        fileSelector.remove();
        window.removeEventListener("focus", handleWindowFocus);
    };

    // Handles the case when user cancels file picker
    const handleWindowFocus = () => {
        setTimeout(() => cleanup(), 150); // slight delay to let 'onchange' fire first if any
    };

    // Listen for file selection
    fileSelector.onchange = async () => {
        const files = Array.from(fileSelector.files);
        cleanup();
        await FileHandler.handleMultipleFiles(files);
    };

    // Watch for window regaining focus (after cancel or select)
    window.addEventListener("focus", handleWindowFocus);

    // Open the dialog
    fileSelector.click();
}

/**
 * Handles file drop events
 * Processes dropped files and updates UI accordingly
 * @param {DragEvent} e - The drop event
 */
async function handleDrop(e) {
    e.preventDefault();
    e.currentTarget.classList.remove("dragActive");
    await FileHandler.handleMultipleFiles(e.dataTransfer.files);
}

/**
 * Converts a Base64 string to an ArrayBuffer
 * @param {string} base64 - The Base64 string to convert
 * @returns {ArrayBuffer} The converted ArrayBuffer
 */
function base64ToArrayBuffer(base64) {
    const binaryString = atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
}

/**
 * Handle file object from extension
 * Listen for the file details sent by the extension's background script
 */
async function setupExtensionMessageListener() {
    const api = typeof browser !== "undefined" ? browser : typeof chrome !== "undefined" ? chrome : null;
    const requestId = new URLSearchParams(location.search).get("extensionRequest");
    if (!requestId || !api?.runtime) return;
    const { consumePendingFile } = await import("./core/extension-handoff.js");
    const promiseAPI = typeof browser !== "undefined" && api === browser;
    const call = (owner, method, ...args) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Extension request timed out")), 10000);
        const success = value => { clearTimeout(timer); resolve(value); };
        const failure = error => { clearTimeout(timer); reject(error); };
        if (promiseAPI) Promise.resolve(owner[method](...args)).then(success, failure);
        else {
            try { owner[method](...args, result => api.runtime.lastError ? failure(new Error(api.runtime.lastError.message)) : success(result)); }
            catch (error) { failure(error); }
        }
    });
    const tab = await call(api.tabs, "getCurrent").catch(() => null);
    const send = message => call(api.runtime, "sendMessage", { ...message, tabId: tab?.id });
    const result = await consumePendingFile(requestId, send, async message => {
        showLoadingScreen();
        const file = new File([base64ToArrayBuffer(message.fileContent)], message.fileName, { type: message.fileType });
        await FileHandler.handleSelectedFile([file]);
    });
    if (result.status === "failed") {
        await resetUI();
        document.documentElement.setAttribute("openedAsNoUI", "false");
        hideLoadingScreen(false);
        const retry = document.createElement("button");
        retry.id = "extension-import-retry";
        retry.textContent = CONFIG.CONST_UI.EXTENSION_HANDOFF_TEXT[CONFIG.RUNTIME_VARS.WEB_LANG === "zh" ? "zh" : "en"].retry;
        retry.addEventListener("click", () => { retry.remove(); setupExtensionMessageListener().catch(console.error); }, { once: true });
        CONFIG.DOM_ELEMENT.DROPZONE.appendChild(retry);
        PopupManager.showNotification({ iconName: "ERROR", iconColor: "error", text: CONFIG.CONST_UI.EXTENSION_HANDOFF_TEXT[CONFIG.RUNTIME_VARS.WEB_LANG === "zh" ? "zh" : "en"].failed });
    }
}
