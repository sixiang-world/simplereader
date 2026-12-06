import { allocateBookId, associateBookFile, getBookId, getBookRevision, processedOriginalRevision } from "./book-identity.js";
/**
 * @fileoverview File handler for processing text files and managing book content
 *
 * This module provides utility functions for:
 * - Processing single and multiple file uploads
 * - File content reading and encoding detection
 * - Book metadata extraction
 * - Content processing and pagination
 * - Bookshelf management
 *
 * @module client/src/modules/file/file-handler
 * @requires client/src/config/index
 * @requires shared/utils/logger
 * @requires client/src/modules/features/reader
 * @requires shared/core/callback/callback-registry
 * @requires client/src/modules/text/text-processor
 * @requires client/src/modules/file/file-processor
 * @requires client/src/modules/components/popup-manager
 * @requires client/src/utils/base
 * @requires client/src/utils/helpers-ui
 * @requires client/src/utils/helpers-bookshelf
 * @requires client/src/utils/helpers-reader
 * @requires client/src/utils/helpers-fonts
 */

import * as CONFIG from "../../config/index.js";
import { Logger } from "../../../../shared/utils/logger.js";
import { reader } from "../reader/reader.js";
import { cbReg } from "../../../../shared/core/callback/callback-registry.js";
import { hooks } from "../../core/hooks.js";
import { TextProcessor } from "../text/text-processor.js";
import { FileProcessor } from "./file-processor.js";
import { EpubConverter } from "../epub/epub-converter.js";
import { openEpubArchive } from "../epub/epub-archive.js";
import { createEpubImageSession, isSupportedEpubImageMime } from "../epub/epub-image-urls.js";
import { findEpubPosition, parseEpubPosition, readEpubPosition, resolveEpubPosition, saveEpubPosition } from "../epub/epub-position.js";
import { bindEpubImageViewer } from "../reader/epub-image-viewer.js";
import { refreshBookmarkControls } from "../reader/bookmarks.js";
import { beginBookProgressSession, readBookProgress, writeBookProgress } from "../../core/book-progress.js";
import { paginateEpub } from "../../../../shared/core/file/epub-pagination.js";
import { pageForLine } from "../../../../shared/core/text/page-navigation.js";
import { snapshotProcessedBook, restoreProcessedBook, isProcessedBookComplete } from "./book-data.js";
import { PopupManager } from "../../components/popup-manager.js";
import { getFootnotes } from "../reader/footnotes.js";
import {
    removeFileExtension,
    formatBytes,
    pairAnchorsAndFootnotes,
    constructNotificationMessageFromArray,
    isSafari,
} from "../../utils/base.js";
import {
    hideDropZone,
    resetDropZoneState,
    updatePaginationCalculations,
    showLoadingScreen,
    hideLoadingScreen,
    hideContent,
    showContent,
    resetUI,
    resetVars,
    getCurrentDisplayLanguage,
} from "../../utils/helpers/ui.js";
import {
    getIsFromLocal,
    getIsOnServer,
    setIsFromLocal,
    setIsOnServer,
} from "../../utils/helpers/bookshelf.js";
import {
    GetScrollPositions,
    getHistoryAndSetChapterTitleActive,
    setTitle,
} from "../../utils/helpers/reader.js";
import { validateFontFile } from "../../utils/helpers/fonts.js";

let unbindComfortImages;
function closeComfortImages() { unbindComfortImages?.(); unbindComfortImages = null; }
cbReg.register("reader:willLoad", closeComfortImages);
cbReg.register("closeBook", closeComfortImages);

/**
 * @class FileHandler
 * @classdesc Handles file uploads and processing
 */
export class FileHandler {
    static #loadController = null;
    static #pendingLaunch = null;
    static #manualLoadGeneration = 0;

    static get manualLoadGeneration() { return this.#manualLoadGeneration; }

    static beginLoad() {
        this.#manualLoadGeneration++;
        this.#pendingLaunch?.abort();
        const controller = new AbortController();
        this.#activateLoad(controller);
        return controller.signal;
    }

    static #activateLoad(controller) {
        this.#loadController?.abort();
        const cleared = cbReg.go("reader:willLoad");
        this.#loadController = controller;
        this.#dbSaveComplete = false;
        this.#processingComplete = false;
        return cleared;
    }

    static #currentEpubLayout() {
        if (!import.meta.env) return "whole";
        if (CONFIG.CONST_CONFIG.EPUB_ORIGINAL_LAYOUT) return "original";
        return CONFIG.CONST_CONFIG.EPUB_CHAPTER_MODE ? "chapter" : "whole";
    }

    /**
     * A picker, drop or system launch can arrive while another book is open.
     * Prepare with a separate signal and promote only once it can be shown.
     */
    static async openLaunchedEpub(file, layout = this.#currentEpubLayout()) {
        const controller = new AbortController();
        this.#pendingLaunch?.abort();
        this.#pendingLaunch = controller;
        const activate = async () => {
            controller.signal.throwIfAborted();
            this.#pendingLaunch = null;
            // The reader tool callbacks are chained asynchronously. If we
            // mounted immediately, the old-book cleanup could remove the
            // new chapter navigation before the next input.
            await this.#activateLoad(controller);
            controller.signal.throwIfAborted();
        };
        try {
            // Preserve the classic whole-book reader's archive path; the
            // chapter and publisher modes keep their on-demand worker.
            const pkg = await this.#openReadableEpubPackage(file, controller.signal, layout === "whole" ? null : openEpubArchive);
            return await this.openEpubFile(file, controller.signal, activate, pkg, layout);
        } finally {
            if (this.#pendingLaunch === controller) this.#pendingLaunch = null;
            if (this.#loadController !== controller) controller.abort();
        }
    }

    static async #openReadableEpubPackage(file, signal, archive = openEpubArchive) {
        try {
            const pkg = await EpubConverter.openPackage(file, { signal, archive });
            if (pkg.chapters.some(chapter => pkg.zip.file(chapter.path))) return pkg;

            // An image-only fixed-layout book may have no chapters in the
            // reflow converter. Import support must not depend on today's
            // reading-layout preference.
            const { openOriginalPublication } = await import("../epub/original-publication.js");
            const publication = await openOriginalPublication(pkg, { signal });
            if (publication.spine.some(chapter => pkg.zip.file(chapter.path))) return pkg;
            throw new Error("EPUB has no supported spine documents in the archive");
        } catch (error) {
            if (signal.aborted) throw signal.reason;
            throw Object.assign(new Error("EPUB package could not be read", { cause: error }), { code: "EPUB_INVALID_PACKAGE" });
        }
    }

    /** For multiple files only probe the package; save originals unchanged. */
    static async checkLaunchedEpub(file) {
        const controller = new AbortController();
        try {
            await this.#openReadableEpubPackage(file, controller.signal);
        } finally {
            controller.abort();
        }
    }

    static #snapshot(extra = {}) {
        return snapshotProcessedBook(CONFIG.VARS, {
            seal_rotate_en: CONFIG.RUNTIME_VARS.STYLE.seal_rotate_en,
            seal_left: CONFIG.RUNTIME_VARS.STYLE.seal_left,
            is_epub: CONFIG.VARS.IS_EPUB,
            ...(CONFIG.VARS.IS_EPUB ? { converted: true, epubConverterVersion: CONFIG.CONST_FILE.EPUB_CONVERTER_VERSION } : {}),
            ...(CONFIG.VARS.EPUB_COVER_DATA_URL ? { coverDataUrl: CONFIG.VARS.EPUB_COVER_DATA_URL } : {}),
            ...(CONFIG.VARS.EPUB_META ? { epubMeta: CONFIG.VARS.EPUB_META } : {}),
            ...extra,
        });
    }

    // All loading paths own the same reader lifecycle, including EPUB links.
    static #mountCurrentBook() {
        setTitle(CONFIG.VARS.BOOK_AND_AUTHOR.bookName);
        cbReg.go("applyReaderMode");
        reader.initTOC();
        reader.processTOC();
        reader.initInternalLinks();
        const footnotes = getFootnotes();
        const paired = pairAnchorsAndFootnotes(CONFIG.VARS.FOOTNOTES);
        footnotes.setFootnoteLookup((marker, index) => paired[marker]?.[Number(index)] || CONFIG.CONST_FOOTNOTE.NOTFOUND);
        footnotes.setup();
        CONFIG.VARS.INIT = false;
        reader.showCurrentPageContent();
        reader.generatePagination();
        updatePaginationCalculations(false);
        GetScrollPositions(false);
        refreshBookmarkControls(reader);
        closeComfortImages();
        if (CONFIG.VARS.IS_EPUB) unbindComfortImages = bindEpubImageViewer(CONFIG.DOM_ELEMENT.CONTENT_CONTAINER);
    }

    /**
     * Logger
     * @private
     * @type {Logger}
     */
    static #logger = Logger.getLogger(this, false);

    /**
     * Flag for database save complete
     * @private
     * @type {boolean}
     */
    static #dbSaveComplete = false;

    /**
     * Flag for processing complete
     * @private
     * @type {boolean}
     */
    static #processingComplete = false;

    /**
     * Mark database save complete
     */
    static markDBSaveComplete() {
        this.#logger.log("FileHandler markDBSaveComplete");
        this.#dbSaveComplete = true;
        this.#checkShowBookshelfBtn();
    }

    /**
     * Mark processing complete
     */
    static markProcessingComplete() {
        this.#logger.log("FileHandler markProcessingComplete");
        this.#processingComplete = true;
        this.#checkShowBookshelfBtn();
    }

    /**
     * Check and show bookshelf trigger button
     */
    static #checkShowBookshelfBtn() {
        this.#logger.log("FileHandler #checkShowBookshelfBtn");
        if (this.#dbSaveComplete && this.#processingComplete) {
            this.#logger.log("FileHandler #checkShowBookshelfBtn callbackRegistry.fire");
            cbReg.go("showBookshelfTriggerBtn");
            this.#dbSaveComplete = false;
            this.#processingComplete = false;
        }
    }

    /**
     * Handles multiple file uploads with bookshelf integration
     * @param {FileList} fileList - List of files to process
     * @param {boolean} isFromLocal - Whether files are from local storage
     * @param {boolean} isOnServer - Whether files are stored on server
     * @returns {Promise<void>}
     */
    static async handleMultipleFiles(fileList, isFromLocal = true, isOnServer = false) {
        let allFiles = Array.from(fileList);
        if (!allFiles.length) return;
        const bookshelfOnly = allFiles.length > 1 || isOnServer;
        // Reject empty text before beginLoad aborts the book currently on screen.
        const emptyFiles = allFiles.filter(file => file.size === 0 && (file.type === CONFIG.CONST_FILE.SUPPORTED_FILE_TYPE ||
            ((!file.type || file.type === "application/octet-stream") && /\.(txt|log)$/i.test(file.name))));
        if (emptyFiles.length) {
            FileHandler.#notifyEmptyText(emptyFiles);
            const empty = new Set(emptyFiles);
            allFiles = allFiles.filter(file => !empty.has(file));
            if (!allFiles.length) return;
        }
        // A single EPUB should not tear down the current book while its ZIP or
        // first render can still fail. Manual intent still supersedes pending OS launches.
        const stageEpub = !bookshelfOnly &&
            allFiles[0].name.toLowerCase().endsWith(CONFIG.CONST_FILE.SUPPORTED_EPUB_EXT);
        if (stageEpub) { this.#manualLoadGeneration++; this.#pendingLaunch?.abort(); }
        const generation = this.#manualLoadGeneration;
        let signal = bookshelfOnly || stageEpub ? null : FileHandler.beginLoad();

        const epubFiles = [];
        let txtFiles = [];
        const otherFiles = [];
        const invalidEpubs = [];
        const plainTextType = CONFIG.CONST_FILE.SUPPORTED_FILE_TYPE;
        for (const file of allFiles) {
            const epubName = file.name.toLowerCase().endsWith(CONFIG.CONST_FILE.SUPPORTED_EPUB_EXT);
            if (epubName && await FileHandler.#isLikelyEpub(file)) {
                epubFiles.push(file);
            } else if (epubName && !(await FileHandler.#isLikelyText(file))) {
                invalidEpubs.push(file.name);
            } else if (epubName || file.type === plainTextType ||
                ((!file.type || file.type === "application/octet-stream") && /\.(txt|log)$/i.test(file.name))) {
                txtFiles.push(file.type === plainTextType ? file :
                    new File([file], file.name, { type: plainTextType, lastModified: file.lastModified }));
            } else {
                otherFiles.push(file);
            }
            signal?.throwIfAborted();
        }

        if (stageEpub && generation !== this.#manualLoadGeneration) return;
        if (!bookshelfOnly && epubFiles.length) {
            const [file] = epubFiles;
            if (file.size > CONFIG.CONST_FILE.MAX_EPUB_FILE_SIZE) {
                this.#notifyEpubFiles(CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_epubTooLarge, [file.name]);
                return;
            }
            const layout = this.#currentEpubLayout();
            try {
                await this.openLaunchedEpub(file, layout);
            } catch (error) {
                if (error?.name === "AbortError") return;
                if (error?.code === "EPUB_INVALID_PACKAGE" || layout !== "original") {
                    this.#notifyEpubFiles(CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_epubInvalid, [file.name]);
                } else {
                    this.#reportPublicationError(error);
                }
            }
            return;
        }

        if (stageEpub && txtFiles.length) signal = FileHandler.beginLoad();
        if (!bookshelfOnly && invalidEpubs.length) {
            this.#notifyEpubFiles(CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_epubInvalid, invalidEpubs);
        }

        const fontValidationResults = await Promise.all(otherFiles.map(file => validateFontFile(file)));
        signal?.throwIfAborted();
        const fontFiles = [];
        const incorrectFonts = [];
        const invalidFiles = [];
        fontValidationResults.forEach((result, index) => {
            const file = otherFiles[index];
            if (result.isValid) fontFiles.push(file);
            else if (result.type === 0) incorrectFonts.push(file.name);
            else invalidFiles.push(file.name);
        });

        // Handle incorrect font files
        if (incorrectFonts.length > 0) {
            if (isSafari()) {
                PopupManager.showNotification({
                    iconName: "SAFARI",
                    iconColor: "error",
                    text: constructNotificationMessageFromArray(
                        CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_fontNotSupportedInSafari,
                        incorrectFonts,
                        {
                            language: getCurrentDisplayLanguage(),
                            maxItems: 3,
                            messageSuffix: CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_andMore,
                        }
                    ),
                });
            } else {
                PopupManager.showNotification({
                    iconName: "FONT_FILE_INVALID",
                    iconColor: "error",
                    text: constructNotificationMessageFromArray(
                        CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_fontFileInvalid,
                        incorrectFonts,
                        {
                            language: getCurrentDisplayLanguage(),
                            maxItems: 3,
                            messageSuffix: CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_andMore,
                        }
                    ),
                });
            }
        }

        // Handle invalid files
        if (invalidFiles.length > 0) {
            PopupManager.showNotification({
                iconName: "WRONG_FILE_TYPE",
                iconColor: "error",
                text: constructNotificationMessageFromArray(
                    CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_wrongFileType,
                    invalidFiles,
                    {
                        language: getCurrentDisplayLanguage(),
                        maxItems: 3,
                        messageSuffix: CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_andMore,
                    }
                ),
            });
        }

        // Handle text file size limit
        const largeTxtFiles = txtFiles.filter((file) => file.size > CONFIG.CONST_FILE.MAX_FILE_SIZE);
        if (largeTxtFiles.length > 0) {
            // Remove large txt files from txtFiles
            txtFiles = txtFiles.filter((file) => !largeTxtFiles.includes(file));

            PopupManager.showNotification({
                iconName: "WRONG_FILE_TYPE",
                iconColor: "error",
                text: constructNotificationMessageFromArray(
                    CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_fileSizeLimit,
                    largeTxtFiles.map((file) => file.name),
                    {
                        language: getCurrentDisplayLanguage(),
                        maxItems: 3,
                        messageSuffix: CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_andMore,
                    }
                ),
            });
        }

        if (fontFiles.length > 0) {
            await cbReg.go("handleMultipleFonts", { files: fontFiles });
        }

        signal?.throwIfAborted();
        if (!bookshelfOnly) {
            const [file] = txtFiles;
            if (file) {
                if (!CONFIG.CONST_CONFIG.ANONYMOUS_MODE) {
                    setIsFromLocal(file.name, getIsFromLocal(file.name) || isFromLocal);
                    setIsOnServer(file.name, getIsOnServer(file.name) || isOnServer);
                }
                await FileHandler.handleSelectedFile([file], null, null, false, signal);
            }
            return;
        }

        const books = txtFiles.map(file => ({ file, isEpub: false }));
        const oversized = [];
        for (const file of epubFiles) {
            if (file.size > CONFIG.CONST_FILE.MAX_EPUB_FILE_SIZE) {
                oversized.push(file.name);
                continue;
            }
            try {
                await this.checkLaunchedEpub(file);
                books.push({ file, isEpub: true });
            } catch {
                invalidEpubs.push(file.name);
            }
        }

        const notification = (label, names) => constructNotificationMessageFromArray(label, names, {
            language: getCurrentDisplayLanguage(),
            maxItems: 3,
            messageSuffix: CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_andMore,
        });
        if (oversized.length) this.#notifyEpubFiles(CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_epubTooLarge, oversized);
        if (invalidEpubs.length) this.#notifyEpubFiles(CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_epubInvalid, invalidEpubs);
        if (!books.length) return;

        const { added = [], failed = [], unavailable = true } = await cbReg.go("importBooksToShelf", {
            books, isFromLocal, isOnServer,
        });
        if (unavailable) {
            PopupManager.showNotification({
                iconName: "ERROR", iconColor: "error",
                text: CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_batchShelfUnavailable,
            });
            return;
        }
        const messages = [];
        if (added.length) messages.push(notification(CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_bookAdded, added));
        if (failed.length) messages.push(notification(CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_failedToSave, failed));
        if (messages.length) {
            PopupManager.showNotification({
                iconName: failed.length ? "ERROR" : "BOOK",
                iconColor: failed.length ? "error" : "info",
                text: messages.join("\n"),
            });
        }
    }

    static #notifyEpubFiles(label, names) {
        PopupManager.showNotification({
            iconName: "WRONG_FILE_TYPE", iconColor: "error",
            text: constructNotificationMessageFromArray(label, names, {
                language: getCurrentDisplayLanguage(), maxItems: 3,
                messageSuffix: CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_andMore,
            }),
        });
    }

    static #notifyEmptyText(files) {
        PopupManager.showNotification({
            iconName: "WRONG_FILE_TYPE", iconColor: "error",
            text: constructNotificationMessageFromArray(CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_emptyFile,
                files.map(file => file.name), { language: getCurrentDisplayLanguage(), maxItems: 3 }),
        });
    }

    /**
     * Handles a single selected file using complete-book processing
     * @param {FileList} fileList - List containing single file to process
     * @param {boolean} isEastern - Whether the file is eastern language
     * @param {string} encoding - The encoding of the file
     * @returns {Promise<void>}
     */
    static async handleSelectedFile(fileList, isEastern = null, encoding = null, forceRefresh = false, signal = FileHandler.beginLoad()) {
        signal.throwIfAborted();
        let processor = null;
        /**
         * Metrics for file processing
         * @private
         * @type {Object}
         * @property {number} fileSize - Size of the file in bytes
         * @property {number} startTime - Start time of the file processing
         * @property {Object} timings - Timings for each step of the file processing
         */
        const metrics = {
            fileSize: 0,
            startTime: performance.now(),
            timings: {},
        };


        /**
         * Finalizes and displays the metrics
         * @private
         * @returns {Promise<void>}
         */
        async function finalizeMetrics() {
            // Wait for one frame to ensure all rendering is complete
            await new Promise(requestAnimationFrame);

            const totalTime = performance.now() - metrics.startTime;

            const metricsData = {
                "File name": metrics.fileName,
                "File size": `${formatBytes(metrics.fileSize)}`,
                "Total time": `${(totalTime / 1000).toFixed(3)} sec`,
                ...Object.fromEntries(
                    Object.entries(metrics.timings)
                        .sort(([, a], [, b]) => b - a)
                        .map(([label, time]) => [label, `${(time / 1000).toFixed(3)} sec`])
                ),
            };

            console.groupCollapsed("[File Processing Metrics]");
            console.table(metricsData);
            console.groupEnd();
        }

        /**
         * Finalizes the file processing and displays the metrics
         * @private
         * @returns {Promise<void>}
         */
        async function finalProcessing(rawBook, originalRevision) {
            // Ensure the file is valid before proceeding
            if (!CONFIG.VARS.FILENAME) {
                throw new Error("Error processing file. No filename found.");
            }

            // Hide loading screen and show the (now-converted) content
            FileHandler.#deferUIUpdate(() => {
                hideDropZone(false);
                hideLoadingScreen(false);
                showContent();
            });
            await cbReg.go("fileAfter");

            signal.throwIfAborted();
            rawBook[processedOriginalRevision] = originalRevision;
            await cbReg.go("saveProcessedBook", rawBook);
            signal.throwIfAborted();
            FileHandler.markDBSaveComplete();
            await finalizeMetrics();
        }

        /**
         * Logs the timing for a specific label
         * @private
         * @param {string} label - Label for the timing
         * @param {number} startTime - Start time of the timing
         */
        function logTiming(label, startTime) {
            metrics.timings[label] = performance.now() - startTime;
        }

        /** Start processing */
        if (!fileList.length || fileList[0].type !== CONFIG.CONST_FILE.SUPPORTED_FILE_TYPE) {
            PopupManager.showNotification({
                iconName: "WRONG_FILE_TYPE",
                text: CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_wrongFileType,
                iconColor: "error",
            });

            // Hide loading screen
            resetDropZoneState();
            hideLoadingScreen();

            return;
        }

        if (fileList[0].size === 0) {
            FileHandler.#notifyEmptyText([fileList[0]]);
            // A stale zero-byte shelf entry is not a successful open.
            throw new Error("Empty text file");
        }

        try {
            // Show loading screen
            hideDropZone();
            hideContent();
            showLoadingScreen();

            resetVars();

            const file = await cbReg.go("fileBefore", fileList[0]);
            signal.throwIfAborted();
            metrics.fileSize = file.size;
            metrics.fileName = file.name;

            // Create processor
            signal.throwIfAborted();
            processor = new FileProcessor(file, isEastern, encoding, { signal });
            CONFIG.VARS.IS_BOOK_OPENED = true;

            // Only detect encoding if not provided
            // console.log("isEastern: ", isEastern);
            // console.log("encoding: ", encoding);
            if (isEastern === null || encoding === null) {
                const encodingStart = performance.now();
                await processor.detectEncodingAndLanguage();
                signal.throwIfAborted();
                CONFIG.VARS.IS_EASTERN_LAN = processor.isEasternLan;
                CONFIG.VARS.ENCODING = processor.encoding;
                logTiming("Encoding detection", encodingStart);
                // console.log("Encoding:", processor.encoding);
                // console.log("isEasternLan:", processor.isEasternLan);
            } else {
                CONFIG.VARS.IS_EASTERN_LAN = isEastern;
                CONFIG.VARS.ENCODING = encoding;
                processor.isEasternLan = isEastern;
                processor.encoding = encoding;

                // Change UI language based on detected language... or not?
                // CONFIG.RUNTIME_VARS.RESPECT_USER_LANG_SETTING = (document.documentElement.getAttribute("respectUserLangSetting") === "true");
                cbReg.go("updateUILanguage", {
                    lang: getCurrentDisplayLanguage(),
                    saveToLocalStorage: false,
                });
            }

            // Process metadata
            const metadataStart = performance.now();
            await processor.processBookMetadata();
            signal.throwIfAborted();
            CONFIG.VARS.BOOK_AND_AUTHOR = processor.bookMetadata;
            CONFIG.VARS.FILENAME = file.name;
            CONFIG.VARS.BOOK_ID = CONFIG.CONST_CONFIG.ANONYMOUS_MODE ? "" : getBookId(file) ?? "";
            CONFIG.VARS.TITLE_PAGE_LINE_NUMBER_OFFSET = processor.title_page_line_number_offset;

            // Detect log mode
            if (CONFIG.CONST_CONFIG.LOG_MODE) {
                CONFIG.VARS.IS_LOG_MODE = true;
            } else if (CONFIG.CONST_CONFIG.LOG_FILENAME_RE?.test(CONFIG.VARS.FILENAME)) {
                // Auto-detect from filename even if log mode is off
                CONFIG.VARS.IS_LOG_MODE = true;
            } else {
                CONFIG.VARS.IS_LOG_MODE = false;
            }
            processor.logMode = CONFIG.VARS.IS_LOG_MODE;
            if (CONFIG.VARS.IS_LOG_MODE) {
                CONFIG.VARS.TITLE_PAGE_LINE_NUMBER_OFFSET = 0;
                processor.title_page_line_number_offset = 0;
            }
            CONFIG.RUNTIME_VARS.STYLE.seal_rotate_en = processor.seal_rotate_en;
            CONFIG.RUNTIME_VARS.STYLE.seal_left = processor.seal_left;
            setTitle(CONFIG.VARS.BOOK_AND_AUTHOR.bookName);
            logTiming("Metadata processing", metadataStart);
            // console.log("Book metadata:", CONFIG.VARS.BOOK_AND_AUTHOR);

            // Parse once before committing a complete book to the reader.
            const parseStart = performance.now();
            const parsed = await processor.processBook();
            signal.throwIfAborted();

            // Commit complete book data
            CONFIG.VARS.FILE_CONTENT_CHUNKS = parsed.htmlLines;
            CONFIG.VARS.ALL_TITLES = parsed.titles;
            CONFIG.VARS.ALL_TITLES_IND = parsed.titles_ind;
            FileHandler.#verifyTitleAndIndexCount("[handleSelectedFile]");
            CONFIG.VARS.FOOTNOTES = parsed.footnotes;
            CONFIG.VARS.FOOTNOTE_PROCESSED_COUNTER = parsed.footnoteCounter;
            CONFIG.VARS.PAGE_BREAKS = parsed.pageBreaks;
            CONFIG.VARS.TOTAL_PAGES = CONFIG.VARS.PAGE_BREAKS.length;
            logTiming("Book processing", parseStart);
            // console.log("CONFIG.VARS.PAGE_BREAKS: ", CONFIG.VARS.PAGE_BREAKS);
            // console.log("CONFIG.VARS.TOTAL_PAGES: ", CONFIG.VARS.TOTAL_PAGES);

            const rawBook = FileHandler.#snapshot();
            // Apply display transforms before the first render.
            await FileHandler.#applyFileAfterProcessHook(signal);
            signal.throwIfAborted();

            // Mount the complete document
            const initialUIStart = performance.now();

            FileHandler.#mountCurrentBook();
            logTiming("Initial UI update", initialUIStart);

            FileHandler.markProcessingComplete();

            // Mark DB save complete if forceRefresh is true
            // since when reprocessing, there's no DB event
            if (forceRefresh) {
                FileHandler.markDBSaveComplete();
            }

            // Retrieve reading history
            await getHistoryAndSetChapterTitleActive(reader.gotoLine.bind(reader), true, true, signal);
            signal?.throwIfAborted();

            // Complete initial processing
            signal.throwIfAborted();
            await finalProcessing(rawBook, getBookRevision(file));
        } catch (error) {
            if (signal?.aborted) throw signal.reason;
            CONFIG.VARS.IS_BOOK_OPENED = false;
            await resetUI();
            throw new Error("Error processing file: " + error);
        } finally {
            processor?.destroy();
        }
    }

    /**
     * Handles a processed book
     * @param {Object} book - Processed book data
     * @returns {Promise<void>}
     */
    static async handleProcessedBook(book, signal = FileHandler.beginLoad()) {
        signal.throwIfAborted();
        // console.log("Processed book: ", book);
        if (isProcessedBookComplete(book)) {
            // Show loading screen
            hideDropZone();
            hideContent();
            showLoadingScreen();

            resetVars();

            CONFIG.VARS.IS_BOOK_OPENED = true;
            CONFIG.VARS.FILENAME = book.displayName ?? book.name;
            CONFIG.VARS.BOOK_ID = CONFIG.CONST_CONFIG.ANONYMOUS_MODE ? "" : book.name;
            CONFIG.VARS.IS_EASTERN_LAN = book.is_eastern_lan ?? TextProcessor.getLanguage(book.file_content_chunks[0]);
            CONFIG.VARS.ENCODING = book.encoding ?? "utf-8";
            CONFIG.VARS.BOOK_AND_AUTHOR = book.bookAndAuthor;
            CONFIG.VARS.TITLE_PAGE_LINE_NUMBER_OFFSET = book.title_page_line_number_offset;
            CONFIG.RUNTIME_VARS.STYLE.seal_rotate_en = book.seal_rotate_en;
            CONFIG.RUNTIME_VARS.STYLE.seal_left = book.seal_left;
            restoreProcessedBook(CONFIG.VARS, book);
            CONFIG.VARS.IS_EPUB = Boolean(book.is_epub);
            signal.throwIfAborted();

            // Set title
            setTitle(CONFIG.VARS.BOOK_AND_AUTHOR.bookName);

            // console.log("isEasternLan: ", CONFIG.VARS.IS_EASTERN_LAN);
            // Change UI language based on detected language... or not?
            // CONFIG.RUNTIME_VARS.RESPECT_USER_LANG_SETTING = (document.documentElement.getAttribute("respectUserLangSetting") === "true");
            cbReg.go("updateUILanguage", {
                lang: getCurrentDisplayLanguage(),
                saveToLocalStorage: false,
            });

            // Run the file:afterProcess hook pipeline (T2S, etc.) BEFORE
            // showing content so the user sees converted text on re-open.
            await FileHandler.#applyFileAfterProcessHook(signal);
            signal.throwIfAborted();

            FileHandler.#mountCurrentBook();

            // Retrieve reading history
            await getHistoryAndSetChapterTitleActive(reader.gotoLine.bind(reader), true, true, signal);
            signal?.throwIfAborted();

            // Hide loading screen
            hideDropZone();
            hideLoadingScreen();
            showContent();
            await cbReg.go("fileAfter");
        } else if (book?.is_epub) {
            const epubFile = new File([book?.data], book.displayName ?? book.name, { type: "application/epub+zip" });
            associateBookFile(epubFile, book.name, book.originalRevision ?? null);
            await FileHandler.openEpubFile(epubFile, signal);
        } else {
            await FileHandler.handleSelectedFile([book?.data], null, null, true, signal);
        }
    }

    /**
     * Checks if CONFIG.VARS.ALL_TITLES and CONFIG.VARS.ALL_TITLES_IND length match
     * @param {string} messageHeader - Message header
     * @throws {Error} If all titles and CONFIG.VARS.ALL_TITLES_IND length mismatch
     */

    /**
     * Handles an EPUB file by converting it to SimpleTextReader's content structure
     * @param {File} file - The EPUB file
     * @returns {Promise<void>}
     */
    static async openEpubFile(file, signal = FileHandler.beginLoad(), activate = null, preparedPackage = null, layout = this.#currentEpubLayout()) {
        // Sample once for this open. Toggling settings must not replace a book
        // that's already being read or interrupt an in-flight chapter.
        if (layout === "original") {
            try {
                const {openPublicationSession} = await import("../reader/publication-session.js");
                const pkg = preparedPackage ?? await EpubConverter.openPackage(file, { signal, archive: openEpubArchive });
                const getBookId = () => CONFIG.CONST_CONFIG.ANONYMOUS_MODE || !CONFIG.RUNTIME_CONFIG.ENABLE_BOOKSHELF ? "" : allocateBookId(file);
                let id = "";
                const bookName = pkg.metadata.title || removeFileExtension(file.name);
                const author = pkg.metadata.author || "";
                await openPublicationSession(pkg, {signal,getBookId,onError:error => this.#reportPublicationError(error),
                    activate:async (host,session) => {
                        if (activate) await activate();
                        signal.throwIfAborted();
                        resetVars(host);
                        id = getBookId();
                        Object.assign(CONFIG.VARS, {
                            IS_EPUB:true, IS_BOOK_OPENED:true, BOOK_ID:id, FILENAME:file.name,
                            IS_EASTERN_LAN:TextProcessor.getLanguage(bookName + " " + (pkg.metadata.language || "")),
                            ENCODING:"utf-8", BOOK_AND_AUTHOR:{bookName,author,bookNameRE:bookName,authorRE:author},
                            EPUB_COVER_DATA_URL:pkg.coverDataUrl, EPUB_META:pkg.metadata, EPUB_SESSION:session,
                            CURRENT_PAGE:1,PAGE_BREAKS:[0],INIT:false,
                        });
                        setTitle(bookName);
                        reader.processTOC();
                        hideDropZone(false); hideLoadingScreen(false); showContent();
                    },
                });
                signal.throwIfAborted();
                await cbReg.go("applyReaderMode");
                await cbReg.go("updateUILanguage", {lang:getCurrentDisplayLanguage(),saveToLocalStorage:false});
                await this.#saveEpubOriginal(id,file,pkg,signal);
                signal.throwIfAborted();
                this.markProcessingComplete(); this.markDBSaveComplete();
                await cbReg.go("fileAfter");
                return true;
            } catch(error) {
                signal.throwIfAborted();
                if (activate) throw error;
                this.#reportPublicationError(error); return false;
            }
        }
        if (layout === "whole") {
            try {
                await this.handleEpubFile(file, signal, activate, preparedPackage);
                return true;
            } catch (error) {
                signal.throwIfAborted();
                if (activate) throw error;
                this.#logger.warn(error);
                return false;
            }
        }
        signal.throwIfAborted();
        const getEligibleBookId = () => CONFIG.CONST_CONFIG.ANONYMOUS_MODE || !CONFIG.RUNTIME_CONFIG.ENABLE_BOOKSHELF ? "" : allocateBookId(file);
        let bookId = getEligibleBookId();
        const dispose = () => { if (this.#loadController?.signal === signal) this.#loadController.abort(); };
        const beginDisplay = () => {
            hideDropZone();
            hideContent();
            showLoadingScreen();
            resetVars();
        };
        let displayStarted = !activate;
        if (displayStarted) beginDisplay();
        try {
            const epub = preparedPackage ?? await EpubConverter.openPackage(file, { signal, archive: openEpubArchive });
            signal.throwIfAborted();
            if (!epub.chapters.length) throw new Error("EPUB has no readable chapters");
            const bookName = epub.metadata.title || removeFileExtension(file.name);
            const author = epub.metadata.author || "";
            const bookAndAuthor = { bookName, author, bookNameRE: bookName, authorRE: author };
            const isEastern = TextProcessor.getLanguage(`${bookName} ${epub.metadata.language || ""}`);
            const assetURL = createEpubImageSession(signal);
            let index = -1;
            let generation = 0;
            let chapterNavigation = new AbortController();
            async function prepare(chapterIndex, guard, imageURL) {
                const chapter = await EpubConverter.convert(file, undefined,
                    { signal: guard, package: epub, chapterIndex, assetURL: imageURL });
                const display = await FileHandler.#prepareDisplay({ metadata: { title: bookName, author },
                    processedLines: chapter.htmlLines, titles: chapter.titles, footnotes: [], footnoteMap: chapter.footnoteMap,
                }, file.name, guard);
                signal.throwIfAborted();
                return { chapter, display };
            }
            const notifyError = error => {
                console.error(error);
                PopupManager.showNotification({ iconName: "ERROR",
                    text: `${CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_failedToOpen} · ${error.message}` });
            };
            async function show(chapterIndex, target, bottom = false, restoring = false, landingRequest = null) {
                if (signal.aborted || !epub.chapters[chapterIndex] ||
                    landingRequest && (landingRequest.guard.aborted || landingRequest.navigation !== chapterNavigation.signal)) return false;
                chapterNavigation.abort();
                chapterNavigation = new AbortController();
                const attempt = ++generation;
                const scoped = landingRequest ? new AbortController() : null;
                const guard = scoped?.signal ?? signal;
                const parents = landingRequest ? [landingRequest.guard, chapterNavigation.signal, signal] : [];
                const abortRead = () => scoped.abort();
                for (const parent of parents) {
                    if (parent.aborted) abortRead();
                    else parent.addEventListener("abort", abortRead, { once: true });
                }
                try {
                    const { chapter, display } = await prepare(chapterIndex, guard, assetURL);
                    if (signal.aborted || guard.aborted || attempt !== generation) return false;
                    const chunks = display.processedLines;
                    const checked = landingRequest ? landingRequest.findLine(chunks) : null;
                    if (landingRequest && (!Number.isSafeInteger(checked) || checked < 0)) return false;
                    const pageBreaks = paginateEpub({ htmlLines: chunks, titles: display.titles }, {
                        ...CONFIG.CONST_PAGINATION, IS_EASTERN_LAN: isEastern, BOOK_AND_AUTHOR: bookAndAuthor,
                        PAGE_BREAK_ON_TITLE: CONFIG.RUNTIME_CONFIG.PAGE_BREAK_ON_TITLE,
                    });
                    if (!displayStarted) {
                        if (!chapter.spineRanges.length) {
                            throw new Error("EPUB has no readable content");
                        }
                        await activate();
                        // Settings may have changed while this candidate was
                        // parsing in the background. Anonymous reads must
                        // never claim shelf or history state.
                        bookId = getEligibleBookId();
                        displayStarted = true;
                        beginDisplay();
                    }
                    index = chapterIndex;
                    Object.assign(CONFIG.VARS, {
                        IS_EPUB: true, IS_BOOK_OPENED: true, BOOK_ID: bookId, FILENAME: file.name,
                        IS_EASTERN_LAN: isEastern, ENCODING: "utf-8", TITLE_PAGE_LINE_NUMBER_OFFSET: 0,
                        EPUB_COVER_DATA_URL: epub.coverDataUrl, EPUB_META: epub.metadata,
                        BOOK_AND_AUTHOR: { ...bookAndAuthor, bookName: display.metadata.title, author: display.metadata.author },
                        FILE_CONTENT_CHUNKS: chunks, ALL_TITLES: display.titles, ALL_TITLES_IND: chapter.titlesInd,
                        FOOTNOTES: display.footnotes, FOOTNOTE_MAP: display.footnoteMap, FRAGMENT_TO_LINE: chapter.fragmentToLine,
                        FILE_TO_LINE: chapter.fileToLine, SPINE_RANGES: chapter.spineRanges, PAGE_BREAKS: pageBreaks,
                        CURRENT_PAGE: 1, TOTAL_PAGES: pageBreaks.length, EPUB_SESSION: session, EPUB_FOOTNOTE_SOURCE: footnotes,
                    });
                    cbReg.go("footnotes:hide");
                    FileHandler.#mountCurrentBook();
                    const path = epub.chapters[index].path;
                    const line = bottom ? chunks.length - 1 : typeof target === "string"
                        ? chapter.fragmentToLine[`${path}#${target}`] ?? 0 : findEpubPosition(chunks, target);
                    if (landingRequest) {
                        // A verified position commits synchronously. No delayed
                        // continuation may move the reader after the user cancels.
                        reader.gotoPage(pageForLine(checked, pageBreaks, pageBreaks.length), "top", false);
                        CONFIG.DOM_ELEMENT.GET_LINE(checked)?.scrollIntoView({ behavior: "instant", block: "start" });
                        return { chunks, line: checked };
                    }
                    if (bottom) reader.gotoPage(pageBreaks.length, "bottom", false);
                    else if (line > 0) await reader.gotoLine(line, false, false);
                    else reader.gotoPage(1, "top", false);
                    if (signal.aborted || attempt !== generation) return false;
                    if (!restoring && bookId && !CONFIG.CONST_CONFIG.ANONYMOUS_MODE) saveEpubPosition(bookId, chunks, line);
                    return true;
                } catch (error) {
                    if (signal.aborted || guard.aborted || attempt !== generation) return false;
                    if (landingRequest || index < 0) throw error;
                    notifyError(error);
                    return false;
                } finally {
                    for (const parent of parents) parent.removeEventListener("abort", abortRead);
                }
            }
            const footnotes = this.#createEpubFootnoteSource(epub, file.name, bookName, author, signal, assetURL);
            const session = {
                get index() { return index; },
                chapters: epub.chapters, entries: epub.tocEntries, show, signal, dispose,
                get navigationSignal() { return chapterNavigation.signal; },
                async readSearchChapter(chapterIndex, guard) {
                    const { display } = await prepare(chapterIndex, guard,
                        (_path, _file, mime) => isSupportedEpubImageMime(mime) ? "data:image/png;base64,AA==" : null);
                    return display.processedLines;
                },
                showSearchResult(chapterIndex, request) {
                    return show(chapterIndex, undefined, false, true, request);
                },
                async openPosition(target, guard = signal) {
                    const saved = parseEpubPosition(target);
                    if (!saved || guard.aborted) return false;
                    const chapterIndex = epub.chapters.findIndex(chapter =>
                        chapter.path === saved.path && chapter.occurrence === saved.occurrence);
                    if (chapterIndex < 0) return false;
                    const landed = await show(chapterIndex, undefined, false, true, {
                        guard, navigation: chapterNavigation.signal, findLine: chunks => resolveEpubPosition(chunks, saved),
                    });
                    if (!landed || guard.aborted || signal.aborted || CONFIG.VARS.EPUB_SESSION !== session ||
                        CONFIG.VARS.FILE_CONTENT_CHUNKS !== landed.chunks || CONFIG.CONST_CONFIG.ANONYMOUS_MODE) return false;
                    if (bookId) saveEpubPosition(bookId, landed.chunks, landed.line);
                    return true;
                },
                openLink({ path, fragment }) {
                    const next = epub.chapters[index]?.path === path ? index : epub.chapters.findIndex(chapter => chapter.path === path);
                    return show(next, fragment);
                },
            };
            let position = readEpubPosition(bookId);
            const raw = readBookProgress(bookId, "position");
            const legacy = readBookProgress(bookId, "line");
            const migrate = raw === null && typeof legacy === "string" && /^[0-9]+$/.test(legacy)
                && Number.isSafeInteger(Number(legacy)) && Number(legacy) > 0;
            if (migrate) {
                // Old releases count across the entire spine. Preserve that number for rollback.
                // Do the one-time read without allocating images from chapters that will not render.
                const flat = await EpubConverter.convert(file, undefined, { package: epub, signal, assetURL: () => "data:image/png;base64,AA==" });
                const at = Number(legacy);
                position = flat.htmlLines[at]?.sourcePosition ?? (at === flat.htmlLines.length - 1
                    ? flat.htmlLines.findLast(line => line.sourcePosition)?.sourcePosition : null);
            }
            const start = position ? epub.chapters.findIndex(chapter =>
                chapter.path === position.path && chapter.occurrence === position.occurrence) : -1;
            if (!activate) await cbReg.go("updateUILanguage", { lang: getCurrentDisplayLanguage(), saveToLocalStorage: false });
            signal.throwIfAborted();
            if (!await show(Math.max(0, start), start >= 0 ? position : undefined, false, true)) {
                signal.throwIfAborted();
                if (activate) throw new Error("EPUB could not be displayed");
                return false;
            }
            signal.throwIfAborted();
            if (migrate && bookId && !CONFIG.CONST_CONFIG.ANONYMOUS_MODE && readBookProgress(bookId, "position") === null && readBookProgress(bookId, "line") === legacy) {
                writeBookProgress(bookId, "position", start >= 0 ? JSON.stringify(position) : "");
            }
            hideDropZone(false);
            hideLoadingScreen(false);
            showContent();
            await this.#saveEpubOriginal(bookId, file, epub, signal);
            signal.throwIfAborted();
            FileHandler.markProcessingComplete();
            FileHandler.markDBSaveComplete();
            await cbReg.go("fileAfter");
            signal.throwIfAborted();
            return true;
        } catch (error) {
            if (signal.aborted) throw signal.reason;
            if (!displayStarted) throw error;
            dispose();
            await resetUI();
            if (this.#loadController?.signal !== signal) return false;
            if (activate) throw error;
            PopupManager.showNotification({ iconName: "ERROR",
                text: `${CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_epubInvalid} · ${error.message}` });
            console.error(error);
            return false;
        }
    }

    static #reportPublicationError(error) {
        console.warn("Could not render EPUB publication", error);
        PopupManager.showNotification({iconName:"ERROR",iconColor:"error",text:getCurrentDisplayLanguage() === "zh"
            ? "原书排版未能打开。可在阅读设置关闭「EPUB 使用原书排版」，再用易笺排版打开。"
            : "Publisher layout could not open this EPUB. For reader layout, turn off “Use publisher layout for EPUB” in Reading settings and reopen."});
    }

    static #createEpubFootnoteSource(epub, filename, title, author, signal, assetURL) {
        const cache = new Map();
        return {
            signal,
            dispose: () => { if (this.#loadController?.signal === signal) this.#loadController.abort(); },
            read(target) {
                if (!cache.has(target.key)) {
                    if (cache.size >= 64) cache.delete(cache.keys().next().value);
                    cache.set(target.key, (async () => {
                        const note = await EpubConverter.readFootnote(epub, target, { signal, assetURL });
                        if (!note) return null;
                        const display = await FileHandler.#prepareDisplay({ metadata: { title, author },
                            processedLines: [], titles: [], footnotes: [], footnoteMap: { [target.key]: note },
                        }, filename, signal);
                        return display.footnoteMap[target.key];
                    })().catch(error => { if (!signal.aborted) console.error(error); return null; }));
                }
                return cache.get(target.key);
            },
        };
    }

    static async #saveEpubOriginal(bookId, file, { coverDataUrl, metadata }, signal) {
        if (!bookId || CONFIG.CONST_CONFIG.ANONYMOUS_MODE) return;
        try {
            const { bookshelf } = await import("../bookshelf/bookshelf.js");
            signal.throwIfAborted();
            if (!bookshelf.enabled) return;
            const exists = await bookshelf.db.isBookExist(bookId);
            signal.throwIfAborted();
            if (CONFIG.CONST_CONFIG.ANONYMOUS_MODE) return;
            if (exists) {
                await bookshelf.db.updateEpubMetadata(bookId, coverDataUrl, metadata, getBookRevision(file));
            } else if (getBookRevision(file) === undefined) {
                await bookshelf.db.putBook(bookId, file, true, false, {
                    isEpub: true, coverDataUrl, epubMeta: metadata,
                });
                beginBookProgressSession(bookId, getBookRevision(file));
                // The original-layout toolbar can exist before a new EPUB is
                // committed; its writer now belongs to this exact original.
                if (!signal.aborted && CONFIG.VARS.BOOK_ID === bookId) refreshBookmarkControls(reader);
            }
        } catch (error) {
            signal.throwIfAborted();
            console.error(error);
            PopupManager.showNotification({ iconName: "ERROR", text: CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_failedToSave });
        }
    }

    static async handleEpubFile(file, signal = FileHandler.beginLoad(), activate = null, preparedPackage = null) {
        signal.throwIfAborted();
        let displayStarted = false;
        const metrics = {
            startTime: performance.now(),
        };
        this.#logger.log(`Starting: ${file.name}`);

        // Hoist loading-text helpers above the try block so the catch handler can
        // safely restore the original loading text even when the error occurs
        // before/inside the conversion call. Declaring them inside try would mask
        // the real error with a ReferenceError in catch.
        const loadingEl = CONFIG.DOM_ELEMENT.LOADING_SCREEN;
        const originalLoadingText = loadingEl?.style.getPropertyValue("--ui_dropZoneText_loading");
        const epubLoadingBase = (() => {
            if (!loadingEl) return "";
            const v = getComputedStyle(loadingEl).getPropertyValue("--ui_dropZoneText_loading_epub").trim();
            return v || "Parsing EPUB...";
        })();
        const setEpubLoadingText = (showEpub) => {
            if (loadingEl) {
                loadingEl.style.setProperty(
                    "--ui_dropZoneText_loading",
                    showEpub ? epubLoadingBase : originalLoadingText
                );
            }
        };

        try {
            // Enforce EPUB file size limit
            if (file.size > CONFIG.CONST_FILE.MAX_EPUB_FILE_SIZE) {
                PopupManager.showNotification({
                    iconName: "WRONG_FILE_TYPE",
                    iconColor: "error",
                    text: constructNotificationMessageFromArray(
                        CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_epubTooLarge,
                        [file.name],
                        {
                            language: getCurrentDisplayLanguage(),
                            maxItems: 1,
                        }
                    ),
                });
                const err = new Error(`EPUB file too large: ${file.size} bytes`);
                err.code = "EPUB_TOO_LARGE";
                throw err;
            }

            const beginDisplay = () => {
                displayStarted = true;
                hideDropZone();
                hideContent();
                showLoadingScreen();
                resetVars();
                CONFIG.VARS.IS_EPUB = true;
                CONFIG.VARS.IS_BOOK_OPENED = true;
                setEpubLoadingText(true);
            };
            if (!activate) beginDisplay();

            const epub = preparedPackage ?? await EpubConverter.openPackage(file, { signal });
            const convertResult = await EpubConverter.convert(file, (step) => {
                if (displayStarted && step !== "complete") setEpubLoadingText(true);
            }, { signal, package: epub });
            signal.throwIfAborted();

            if (activate) {
                if (!convertResult.spineRanges.length) {
                    throw new Error("EPUB has no readable content");
                }
                await activate();
                beginDisplay();
            }
            this.#logger.log(`Convert returned: ${convertResult.htmlLines.length} lines, ${convertResult.titles.length} titles`);

            // Surface missing spine files so the user knows the book loaded incompletely.
            if (convertResult.missingFiles?.length > 0) {
                this.#logger.warn(`EPUB missing spine file(s): ${convertResult.missingFiles.join(", ")}`);
                PopupManager.showNotification({
                    iconName: "BOOK",
                    iconColor: "warning",
                    text: constructNotificationMessageFromArray(
                        CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_epubMissingSpine,
                        convertResult.missingFiles,
                        { language: getCurrentDisplayLanguage(), maxItems: 3 }
                    ),
                });
            }

            // Set metadata
            const bookName = convertResult.metadata.title || removeFileExtension(file.name);
            const author = convertResult.metadata.author || "";
            this.#logger.log(`Book: "${bookName}" by "${author}"`);
            CONFIG.VARS.BOOK_AND_AUTHOR = {
                bookName,
                author,
                bookNameRE: bookName,
                authorRE: author,
            };
            CONFIG.VARS.FILENAME = file.name;
            CONFIG.VARS.BOOK_ID = !CONFIG.CONST_CONFIG.ANONYMOUS_MODE && CONFIG.RUNTIME_CONFIG.ENABLE_BOOKSHELF
                ? allocateBookId(file) : "";
            // Store extended EPUB metadata for bookshelf info display
            CONFIG.VARS.EPUB_META = {
                publisher: convertResult.metadata.publisher || "",
                date: convertResult.metadata.date || "",
                description: convertResult.metadata.description || "",
                subjects: convertResult.metadata.subjects || [],
                language: convertResult.metadata.language || "",
            };
            // Detect language from actual content, not just title/author
            const contentSample = convertResult.htmlLines
                .filter(l => l.elementType === "p" || l.elementType === "h")
                .slice(0, 10)
                .map(l => l.content || "")
                .join(" ")
                .replace(/<[^>]*>/g, "")
                .slice(0, 500);
            const languageHint = convertResult.metadata?.language || "";
            CONFIG.VARS.IS_EASTERN_LAN = TextProcessor.getLanguage(
                (bookName + " " + author + " " + languageHint + " " + contentSample).slice(0, 1000)
            );
            CONFIG.VARS.ENCODING = "utf-8";
            CONFIG.VARS.TITLE_PAGE_LINE_NUMBER_OFFSET = 0;

            // Set content
            CONFIG.VARS.FILE_CONTENT_CHUNKS = convertResult.htmlLines;
            CONFIG.VARS.ALL_TITLES = convertResult.titles;
            CONFIG.VARS.ALL_TITLES_IND = convertResult.titlesInd;
            FileHandler.#verifyTitleAndIndexCount("[handleEpubFile]");
            CONFIG.VARS.FOOTNOTES = [];
            CONFIG.VARS.FOOTNOTE_PROCESSED_COUNTER = 0;
            // Phase 3: EPUB footnote map and cross-chapter link index.
            // footnoteMap: {footnoteId: htmlContent} for noteref popups.
            // fragmentToLine: {"filePath#id": lineNumber} for internal link jumps.
            CONFIG.VARS.FOOTNOTE_MAP = convertResult.footnoteMap || {};
            CONFIG.VARS.FRAGMENT_TO_LINE = convertResult.fragmentToLine || {};
            CONFIG.VARS.FILE_TO_LINE = convertResult.fileToLine || {};
            CONFIG.VARS.SPINE_RANGES = convertResult.spineRanges || [];
            CONFIG.VARS.EPUB_COVER_DATA_URL = convertResult.coverDataUrl || null;
            CONFIG.VARS.EPUB_FOOTNOTE_SOURCE = this.#createEpubFootnoteSource(epub, file.name, bookName, author, signal);

            const pageBreaks = paginateEpub({
                htmlLines: CONFIG.VARS.FILE_CONTENT_CHUNKS,
                titles: CONFIG.VARS.ALL_TITLES,
            }, {
                ...CONFIG.CONST_PAGINATION,
                IS_EASTERN_LAN: CONFIG.VARS.IS_EASTERN_LAN,
                BOOK_AND_AUTHOR: CONFIG.VARS.BOOK_AND_AUTHOR,
                PAGE_BREAK_ON_TITLE: CONFIG.RUNTIME_CONFIG.PAGE_BREAK_ON_TITLE,
            });

            CONFIG.VARS.PAGE_BREAKS = pageBreaks;
            CONFIG.VARS.TOTAL_PAGES = pageBreaks.length;
            CONFIG.VARS.CURRENT_PAGE = 1;
            this.#logger.log(`Pagination: ${pageBreaks.length} pages`);

            const rawBook = FileHandler.#snapshot({ data: file });
            await FileHandler.#applyFileAfterProcessHook(signal);
            signal.throwIfAborted();

            // Set title
            this.#logger.log("Setting title...");
            setTitle(bookName);

            // Update UI language
            this.#logger.log("Updating UI language...");
            cbReg.go("updateUILanguage", {
                lang: getCurrentDisplayLanguage(),
                saveToLocalStorage: false,
            });

            FileHandler.#mountCurrentBook();
            signal.throwIfAborted();
            if (CONFIG.VARS.BOOK_ID) {
                await this.#saveEpubOriginal(CONFIG.VARS.BOOK_ID, file, epub, signal);
                signal.throwIfAborted();
                await cbReg.go("saveProcessedBook", rawBook);
                signal.throwIfAborted();
            }

            FileHandler.markProcessingComplete();
            FileHandler.markDBSaveComplete();

            // A readable book still has a position even if it has no headings.
            await getHistoryAndSetChapterTitleActive(reader.gotoLine.bind(reader), convertResult.titles.length > 0, true, signal);
            signal.throwIfAborted();

            // Finalize UI
            this.#logger.log("Hiding loading screen...");
            setEpubLoadingText(false);
            hideDropZone(false);
            hideLoadingScreen(false);
            showContent();
            this.#logger.log("UI finalized, triggering fileAfter...");
            await cbReg.go("fileAfter");
            this.#logger.log("Done.");

            const elapsed = (performance.now() - metrics.startTime) / 1000;
            this.#logger.log(`Book opened in ${elapsed.toFixed(3)}s: "${bookName}" by ${author}`);

        } catch (error) {
            if (signal.aborted) throw signal.reason;
            if (activate && !displayStarted) throw error;
            setEpubLoadingText(false);
            CONFIG.VARS.IS_BOOK_OPENED = false;
            await resetUI();
            if (activate) throw error;
            // EPUB_TOO_LARGE already surfaced a specific notification above;
            // skip the generic catch notification to avoid a double popup
            // whose generic message would overwrite the specific reason.
            if (error?.code !== "EPUB_TOO_LARGE") {
                const isZipError = /central directory|is this a zip/i.test(error?.message || "");
                PopupManager.showNotification({
                    iconName: isZipError ? "WRONG_FILE_TYPE" : "ERROR",
                    text: isZipError
                        ? (CONFIG.RUNTIME_VARS.STYLE.ui_notification_text_epubInvalid || "Invalid or unreadable EPUB file")
                        : "Failed to open EPUB file. The file may be corrupted or DRM-protected.",
                    iconColor: "error",
                });
            }
            throw new Error("Error processing EPUB file: " + error);
        }
    }

    static #verifyTitleAndIndexCount(messageHeader) {
        if (CONFIG.VARS.ALL_TITLES.length !== Object.keys(CONFIG.VARS.ALL_TITLES_IND).length) {
            console.log("CONFIG.VARS.ALL_TITLES: ", CONFIG.VARS.ALL_TITLES.length, CONFIG.VARS.ALL_TITLES);
            console.log(
                "CONFIG.VARS.ALL_TITLES_IND: ",
                Object.keys(CONFIG.VARS.ALL_TITLES_IND).length,
                CONFIG.VARS.ALL_TITLES_IND
            );
            throw new Error(`${messageHeader} All titles and all titles indices length mismatch.`);
        }
    }

    /**
     * Quick magic-number check: is this File actually a ZIP (EPUB) container?
     * EPUBs are ZIP files; the first 4 bytes are `PK\x03\x04` (or `PK\x05\x06`
     * for an empty zip). Files that fail this check are almost certainly TXT
     * or other formats that were misnamed .epub — we let them fall through to
     * the TXT path instead of handing them to JSZip (which throws an opaque
     * "Can't find end of central directory" error).
     *
     * @private
     * @static
     * @param {File} file
     * @returns {Promise<boolean>} true if the file starts with a ZIP signature
     */
    static async #isLikelyEpub(file) {
        try {
            // Only need the first 4 bytes to check the magic number.
            // slice(0, 4) on a File returns a Blob; arrayBuffer() resolves to
            // a small ArrayBuffer regardless of original file size.
            const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
            // PK\x03\x04 = regular zip entry; PK\x05\x06 = empty archive
            return (
                head[0] === 0x50 && head[1] === 0x4b &&
                ((head[2] === 0x03 && head[3] === 0x04) || (head[2] === 0x05 && head[3] === 0x06))
            );
        } catch (e) {
            this.#logger.log("isLikelyEpub check failed:", e);
            return false;
        }
    }

    /**
     * Heuristic text/binary check for misnamed .epub files that are not
     * actually ZIPs. A file reclassified from .epub → TXT only because its
     * name ends in .epub may in fact be a renamed binary (e.g. an image or
     * office document). Feeding such bytes to the text decoder produces
     * unreadable garbage. We sample the first 1KB and count NUL bytes and
     * non-text control bytes (outside tab/newline/cr and printable ASCII
     * ranges). NULs are essentially never present in genuine text files, so
     * we reject at 1%; control characters are also rare, so we reject at 10%.
     * High-bit bytes (≥128) are allowed because they are typical of UTF-8/GBK
     * multibyte sequences in CJK text.
     * @private
     * @static
     * @param {File} file
     * @returns {Promise<boolean>} true if the file looks like text
     */
    static async #isLikelyText(file) {
        try {
            const sample = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
            if (sample.length === 0) return false;
            let nulls = 0;
            let nonText = 0;
            for (let i = 0; i < sample.length; i++) {
                const b = sample[i];
                if (b === 0) nulls++;
                // Count bytes outside tab(9), LF(10), CR(13), printable ASCII
                // (32-126), and high-bit CJK bytes (≥128). These are control
                // characters that should be rare in any text file.
                if (
                    b !== 9 && b !== 10 && b !== 13 &&
                    !(b >= 32 && b <= 126) && b < 128
                ) {
                    nonText++;
                }
            }
            const n = sample.length;
            return nulls / n <= 0.01 && nonText / n <= 0.1;
        } catch (e) {
            this.#logger.log("isLikelyText check failed:", e);
            // On check failure, fall back to the historical behavior
            // (treat as text) so we don't regress the "still readable" case.
            return true;
        }
    }

    /**
     * Defers UI update if an animation is in progress
     * @param {Function} updateFn - The function to execute
     * @param {boolean} consoleLog - Whether to log to console
     */
    static #deferUIUpdate(updateFn, consoleLog = false) {
        const signal = this.#loadController?.signal;
        const originalUpdate = updateFn;
        updateFn = () => { if (!signal?.aborted) originalUpdate(); };
        if (PopupManager.isAnimating) {
            if (consoleLog) {
                // Extract operation name and categorize
                let operationName = updateFn
                    .toString()
                    .replace(/\s+/g, " ")
                    .match(/=>.*?{(.*?)}/)?.[1];

                // Add icon and categorize based on operation type
                let formattedOperation;
                if (operationName?.includes("requestAnimationFrame")) {
                    formattedOperation =
                        "🔄 Heavy UI Updates: " + operationName.match(/reader\.\w+|update\w+|Get\w+/g)?.join(" → ");
                } else if (operationName?.includes("hideDropZone") || operationName?.includes("showContent")) {
                    formattedOperation = "👁️ Visibility: " + operationName.match(/hide\w+|show\w+/g)?.join(", ");
                } else if (operationName?.includes("paginationIndicator")) {
                    formattedOperation = "🧹 Cleanup: remove pagination indicator";
                } else if (operationName?.includes("triggerCustomEvent") || operationName?.includes("cbReg.go")) {
                    formattedOperation = "🔔 Event: " + operationName.match(/"([^"]+)"/)?.[1];
                }

                console.log("[UI Update] Deferring:", {
                    operations: formattedOperation || "anonymous function",
                    time: new Date().toLocaleTimeString("en-US", {
                        hour12: false,
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                    }),
                    queueSize: PopupManager.pendingUIUpdates.size + 1,
                });
            }

            PopupManager.pendingUIUpdates.add(updateFn);
        } else {
            updateFn();
        }
    }

    /**
     * Run the file:afterProcess hook pipeline and mirror the (possibly
     * mutated) result back into CONFIG.VARS.
     *
     * This is the canonical transform hook for post-processing the
     * bookData before it gets saved to the bookshelf and rendered.
     * Currently used by:
     *   - client/src/core/t2s.js — Traditional→Simplified Chinese
     *
     * The hook receives `{ bookData, file }` and may return a mutated
     * bookData. We mirror the result back into CONFIG.VARS so downstream
     * consumers (saveProcessedBook, reader) see the converted content.
     *
     * Must be called from EVERY code path that finalizes a book open:
     *   - finalProcessing() (TXT path)
     *   - handleProcessedBook() (re-open from bookshelf)
     *   - handleEpubFile() (EPUB path)
     *
     * Hook errors are isolated by hooks.run() — a misbehaving hook will
     * be logged and skipped, leaving CONFIG.VARS unchanged.
     *
     * @private
     * @static
     * @returns {Promise<void>}
     */
    static async #applyFileAfterProcessHook(signal) {
        // Defensive: if FILENAME is missing we can't construct the file
        // context, but still run the hook so it can observe the (incomplete)
        // state. Most hooks will early-return on missing bookData.
        if (!CONFIG.VARS.FILENAME || CONFIG.VARS.IS_LOG_MODE) return;

        const bookDataSnapshot = {
            metadata: {
                title: CONFIG.VARS.BOOK_AND_AUTHOR?.bookName ?? "",
                author: CONFIG.VARS.BOOK_AND_AUTHOR?.author ?? "",
            },
            processedLines: CONFIG.VARS.FILE_CONTENT_CHUNKS,
            titles: CONFIG.VARS.ALL_TITLES,
            footnotes: CONFIG.VARS.FOOTNOTES,
            footnoteMap: CONFIG.VARS.FOOTNOTE_MAP,
        };
        const hookCtx = { bookData: await FileHandler.#prepareDisplay(bookDataSnapshot, CONFIG.VARS.FILENAME, signal) };
        if (hookCtx.bookData) {
            if (hookCtx.bookData.processedLines) {
                CONFIG.VARS.FILE_CONTENT_CHUNKS = hookCtx.bookData.processedLines;
            }
            if (hookCtx.bookData.titles) {
                CONFIG.VARS.ALL_TITLES = hookCtx.bookData.titles;
            }
            if (hookCtx.bookData.footnotes) {
                CONFIG.VARS.FOOTNOTES = hookCtx.bookData.footnotes;
            }
            if (hookCtx.bookData.footnoteMap) CONFIG.VARS.FOOTNOTE_MAP = hookCtx.bookData.footnoteMap;
            if (hookCtx.bookData.metadata && CONFIG.VARS.BOOK_AND_AUTHOR) {
                const { title, author } = hookCtx.bookData.metadata;
                CONFIG.VARS.BOOK_AND_AUTHOR = {
                    ...CONFIG.VARS.BOOK_AND_AUTHOR,
                    ...(typeof title === "string" ? { bookName: title } : {}),
                    ...(typeof author === "string" ? { author } : {}),
                };
            }
        }
    }
    static async #prepareDisplay(bookData, name, signal) {
        const result = await hooks.run("file:afterProcess", { bookData, file: { name } });
        signal?.throwIfAborted();
        return result?.bookData ?? bookData;
    }

}
