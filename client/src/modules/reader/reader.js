/**
 * @fileoverview Reader module for handling document title, progress tracking, table of contents, and pagination.
 *
 * This module provides functions to set the document title, manage reading progress, process the table of contents,
 * display current page content, and generate pagination controls.
 *
 * @module client/src/modules/features/reader
 * @requires client/src/config/index
 * @requires client/src/config/icons
 * @requires shared/core/callback/callback-registry
 * @requires client/src/modules/text/text-processor
 * @requires client/src/modules/features/footnotes
 * @requires client/src/modules/components/message-indicator
 * @requires client/src/utils/base
 * @requires client/src/utils/helpers-reader
 */

import * as CONFIG from "../../config/index.js";
import { ICONS } from "../../config/icons.js";
import { cbReg } from "../../../../shared/core/callback/callback-registry.js";
import { TextProcessor } from "../text/text-processor.js";
import { getFootnotes } from "./footnotes.js";
import { MessageIndicator } from "../../components/message-indicator.js";
import {
    isVariableDefined,
    getSizePrecise,
    outerHeight,
    enableScroll,
    disableScroll,
    isElementInContainer,
    getScrollY,
} from "../../utils/base.js";
import {
    GetScrollPositions,
    pinReadingProgress,
    setHistory,
    setChapterTitleActive,
    showOriginalTitle,
    showShortenedTitle,
    getCurrentTitleLineNumber,
} from "../../utils/helpers/reader.js";
import { resolveEpubHref } from "../../../../shared/core/file/epub-path.js";
import { beginReadingJump } from "./reading-jumps.js";
import { search } from "./search.js";
import { pageForLine } from "../../../../shared/core/text/page-navigation.js";
import { goLine } from "./go-line.js";

/**
 * Reader module for handling document title, progress tracking, table of contents, and pagination.
 * @public
 * @namespace
 */
export const reader = {
    /**
     * Size of 1em in pixels for the content container and TOC container
     * @type {number}
     * @private
     */
    EM_IN_PX_CONTENT: getSizePrecise("1em", CONFIG.DOM_ELEMENT.CONTENT_CONTAINER),
    EM_IN_PX_TOC: getSizePrecise("1em", CONFIG.DOM_ELEMENT.TOC_CONTAINER),

    /**
     * Scroll event listener for infinite scroll mode
     * @type {Function|null}
     * @private
     */
    SCROLL_EVENT_LISTENER: null,

    /**
     * Initializes the table of contents (TOC)
     * @public
     */
    initTOC() {
        // Remove the old event listener if it exists
        if (this._handleTOCClickBound) {
            CONFIG.DOM_ELEMENT.TOC_CONTAINER.removeEventListener("click", this._handleTOCClickBound);
        }
        // Bind the event handler and save the reference
        this._handleTOCClickBound = this._handleTOCClick.bind(this);
        CONFIG.DOM_ELEMENT.TOC_CONTAINER.addEventListener("click", this._handleTOCClickBound);
    },

    /**
     * Initializes internal link click interception for EPUB cross-chapter
     * navigation. Uses event delegation on the content container so it
     * survives re-renders without rebinding.
     * @public
     */
    initInternalLinks() {
        if (this._handleInternalLinkClickBound) {
            CONFIG.DOM_ELEMENT.CONTENT_CONTAINER.removeEventListener("click", this._handleInternalLinkClickBound);
        }
        this._handleInternalLinkClickBound = this._handleInternalLinkClick.bind(this);
        CONFIG.DOM_ELEMENT.CONTENT_CONTAINER.addEventListener("click", this._handleInternalLinkClickBound);
    },

    /**
     * Handles clicks on internal EPUB links (#fragment or relative path#fragment).
     * Resolves the target via CONFIG.VARS.FRAGMENT_TO_LINE and jumps to it.
     * @param {Event} e - The click event
     * @private
     */
    async _handleInternalLinkClick(e) {
        const link = e.target.closest?.("a");
        if (!link || link.getAttribute("rel") === "footnote") return;
        const line = link.closest("[data-line-num]");
        if (!line) return;
        const lineNumber = Number(line.dataset.lineNum);
        const spinePath = CONFIG.VARS.FILE_CONTENT_CHUNKS[lineNumber]?.spinePath ||
            CONFIG.VARS.SPINE_RANGES?.find(range => lineNumber >= range.start && lineNumber < range.end)?.path;
        if (!spinePath) return;
        const target = resolveEpubHref(link.getAttribute("href"), spinePath);
        if (!target) return; // External URLs retain their normal browser behavior.
        e.preventDefault();
        const fragmentToLine = CONFIG.VARS.FRAGMENT_TO_LINE || {};
        const fileToLine = CONFIG.VARS.FILE_TO_LINE || {};
        const targetLine = target.fragment ? fragmentToLine[target.key] : fileToLine[target.path];
        const finish = beginReadingJump();
        if (typeof targetLine === "number") {
            if (await this.gotoLine(targetLine, false) === 0) finish();
        } else if (await CONFIG.VARS.EPUB_SESSION?.openLink(target)) finish();
    },

    /**
     * Handles TOC (Table of Contents) click events
     * Navigates to the clicked line and scrolls to its position
     * One handler for the entire TOC
     * @param {Event} e - The click event object
     * @private
     */
    async _handleTOCClick(e) {
        const target = e.target;
        if (
            (target.tagName === "A" && target.id.startsWith("a")) ||
            (target.tagName === "SPAN" && target.id.startsWith("span"))
        ) {
            e.preventDefault();
            const lineNum = parseInt(target.id.replace(/[^\d]/g, ""), 10);
            // console.log("Clicked TOC line number:", lineNum);

            const finish = beginReadingJump();
            await this.gotoChapterTitleLine(lineNum);
            finish();
        }
    },

    /**
     * Processes the table of contents (TOC) and creates clickable links for each chapter.
     * @public
     */
    processTOC() {
        this._tocList?.destroy();
        if (CONFIG.VARS.EPUB_SESSION) {
            this._tocList = null;
            CONFIG.DOM_ELEMENT.TOC_CONTAINER.replaceChildren();
            return null;
        }
        const tocScroller = document.createElement("div");
        tocScroller.id = "toc-scroller";

        const tocConfig = {
            itemHeight: reader.EM_IN_PX_TOC * 2.8, // refer to ui.css - 1.2em (font size) + 0.3em (top margin) + 1.3em (bottom margin) = 2.8em
            total: CONFIG.VARS.ALL_TITLES.length,
            reverse: false,
            scrollerTagName: "div",
            scroller: tocScroller,
            latestTitleIndex: -1,
            latestLineNum: -1,

            generate(i) {
                const titleContainer = document.createElement("div");

                if (CONFIG.VARS.ALL_TITLES && CONFIG.VARS.ALL_TITLES.length > 0) {
                    this.latestTitleIndex = i;
                    const [title, lineNum, shortTitle, isCustomOnly, tocLevel] = CONFIG.VARS.ALL_TITLES[i];
                    this.latestLineNum = lineNum;

                    // To preserve toc-active class after scrolling
                    const isCurrentTitleActive = lineNum === CONFIG.VARS.ACTIVE_TITLE;
                    const activeTitleToken = isCurrentTitleActive ? " toc-active" : "";

                    titleContainer.classList.add("chapter-title-container");
                    titleContainer.classList.add(isCustomOnly ? "title-custom" : "title-base");
                    if (tocLevel && tocLevel > 0) {
                        titleContainer.classList.add(`toc-level-${Math.min(tocLevel, 5)}`);
                    }
                    if (isCurrentTitleActive) {
                        titleContainer.classList.add(activeTitleToken.trim());
                    }
                    titleContainer.id = `title_${lineNum}`;
                    titleContainer.dataset.index = i;
                    titleContainer.dataset.lineNum = lineNum;
                    titleContainer.innerHTML = `
                        <a id="a${lineNum}_bull" href="#line${lineNum}" class="prevent-select toc-bullet${activeTitleToken}" style="cursor: pointer;"></a>
                        <a id="a${lineNum}" href="#line${lineNum}" class="prevent-select toc-text title-original${activeTitleToken}" style="cursor: pointer;"><span id="span${lineNum}" class="toc-text-span"></span></a>
                        <a id="a${lineNum}_alt" href="#line${lineNum}" class="prevent-select toc-text title-shortened hidden${activeTitleToken}" style="cursor: pointer;"><span id="span${lineNum}_alt" class="toc-text-span"></span></a>
                    `;
                    titleContainer.querySelector(`#span${lineNum}`).textContent = title;
                    titleContainer.querySelector(`#span${lineNum}_alt`).textContent = shortTitle;
                }

                return titleContainer;
            },

            afterRender() {
                // HyperList renders synchronously, including during construction
                // before the new container is attached. Notify after attachment.
                const index = this.latestTitleIndex;
                const lineNum = this.latestLineNum;
                queueMicrotask(() => {
                    if (!tocContainer.isConnected || !tocContainer.querySelector(`#title_${lineNum}`)) return;
                    const height = parseFloat(tocScroller.style.height);
                    cbReg.go("tocRendered", {
                        percentage: height > 0 ? (tocContainer.scrollTop / height) * 100 : 0,
                        index,
                        lineNum,
                    });
                });
            },
        };

        const tocContainer = document.createElement("div");
        tocContainer.id = "toc-list";

        // window.onresize = (e) => {
        //     tocList.refresh(tocContainer, tocConfig);
        // };

        tocContainer.addEventListener("mouseleave", () => {
            GetScrollPositions(false);
        });

        const tocList = HyperList.create(tocContainer, tocConfig);
        this._tocList = tocList;
        CONFIG.DOM_ELEMENT.TOC_CONTAINER.replaceChildren(tocContainer);
        return tocList;
    },

    /**
     * Displays the content of the current page based on the current page index and configuration settings.
     * @public
     */
    showCurrentPageContent() {
        if (CONFIG.VARS.EPUB_SESSION?.isOriginal) return;
        try {
            const contentChunks = CONFIG.VARS.FILE_CONTENT_CHUNKS;
            const maxLines = contentChunks.length;
            const [startIndex, endIndex] = this._getCurrentPageIndices();
            if (startIndex === -1 || endIndex === -1) {
                throw new Error("Invalid page indices");
            }

            CONFIG.DOM_ELEMENT.CONTENT_CONTAINER.innerHTML = "";

            // process line by line - fast
            if (maxLines > 0) {
                for (let j = startIndex; j < endIndex; j++) {
                    const currentLine = contentChunks[j];
                    if (typeof currentLine === "object") {
                        // v1.6.4 and above
                        const [processedContent, lineType] = TextProcessor.createDOM(currentLine);

                        if (lineType === "e" && processedContent.innerHTML.trim() === "") {
                            continue;
                        }
                        CONFIG.DOM_ELEMENT.CONTENT_CONTAINER.appendChild(processedContent);
                    } else {
                        // v1.6.3 and below
                        if (currentLine.trim()) {
                            const [processedContent, lineType] = TextProcessor.processAndCreateDOM(
                                currentLine,
                                j,
                                j < CONFIG.VARS.TITLE_PAGE_LINE_NUMBER_OFFSET || j === maxLines - 1
                            );
                            if (lineType === "e" && processedContent.innerHTML.trim() === "") {
                                continue;
                            }
                            CONFIG.DOM_ELEMENT.CONTENT_CONTAINER.appendChild(processedContent);
                        }
                    }
                }
            }

            // Set up footnote
            getFootnotes();
        } catch (error) {
            console.error("Error showing page content:", error);
        }
    },

    /**
     * Gets the start and end indices of the current page
     * @returns {Array} - The start and end indices of the current page
     * @private
     */
    _getCurrentPageIndices() {
        try {
            const contentChunks = CONFIG.VARS.FILE_CONTENT_CHUNKS;
            const maxLines = contentChunks.length;
            const startIndex = CONFIG.VARS.PAGE_BREAKS[CONFIG.VARS.CURRENT_PAGE - 1] || 0;
            const endIndex = CONFIG.VARS.PAGE_BREAKS[CONFIG.VARS.CURRENT_PAGE] || maxLines;
            // console.log("pageBreaks: ", CONFIG.VARS.PAGE_BREAKS);
            // console.log("currentPage: ", CONFIG.VARS.CURRENT_PAGE);
            // console.log("startIndex: ", startIndex, "endIndex: ", endIndex);
            return [startIndex, Math.min(endIndex, maxLines)];
        } catch (error) {
            console.error("Error getting current page indices:", error);
            return [-1, -1];
        }
    },

    /**
     * Generates pagination controls for navigating through pages.
     * @public
     */
    generatePagination() {
        // Save the existing processing indicator if it exists
        const existingProcessing = CONFIG.DOM_ELEMENT.PAGINATION_INDICATOR;

        CONFIG.DOM_ELEMENT.PAGINATION_CONTAINER.innerHTML = "";
        // CONFIG.DOM_ELEMENT.PAGINATION_CONTAINER.style.borderColor = CONFIG.RUNTIME_VARS.STYLE.borderColor;
        const paginationList = document.createElement("div");
        paginationList.classList.add("pagination");

        const showPages = this._getPageList(
            CONFIG.VARS.TOTAL_PAGES,
            CONFIG.VARS.CURRENT_PAGE,
            parseInt(CONFIG.RUNTIME_VARS.STYLE.ui_numPaginationItems),
            CONFIG.VARS.IS_PROCESSING
        );

        for (let i = 1; i <= showPages.length; i++) {
            // Add a prev page button
            if (showPages[i - 1] === 1) {
                const paginationItem_prev = document.createElement("div");
                paginationItem_prev.id = "page-prev";
                const tempItem = document.createElement("a");
                tempItem.href = "#";
                tempItem.addEventListener("click", (e) => {
                    e.preventDefault();
                    this.gotoPrevPage(true);
                });
                tempItem.classList.add("prevent-select", "page");
                tempItem.innerText = "«";
                paginationItem_prev.appendChild(tempItem);

                if (CONFIG.VARS.EPUB_SESSION?.isOriginal ? !CONFIG.VARS.EPUB_SESSION.canMove(-1) : CONFIG.VARS.CURRENT_PAGE === 1 && !(CONFIG.VARS.EPUB_SESSION?.index > 0)) {
                    paginationItem_prev.classList.add("disabled-btn");
                }
                paginationList.appendChild(paginationItem_prev);
            }

            if (showPages[i - 1] === 0) {
                // Add a page jump input field
                const paginationItem = document.createElement("div");
                paginationItem.id = `page-jump-input_${i - 1}`;
                const tempItem = document.createElement("a");
                const tempInput = document.createElement("input");

                tempItem.href = "#!";
                tempItem.classList.add("page-input-container");
                tempInput.type = "text";
                tempInput.classList.add("page-jump-input");
                tempInput.placeholder = "···";
                tempInput.size = 1;
                tempInput.id = tempInput.name = `page-jump-input_${i - 1}-input`;

                tempInput.addEventListener("input", (e) => {
                    e.target.size = e.target.value.length || 1;
                });
                tempInput.addEventListener("keypress", this.gotoPageInputField.bind(this));

                tempItem.appendChild(tempInput);
                paginationItem.appendChild(tempItem);
                paginationList.appendChild(paginationItem);
            } else {
                // Add a page number button
                const paginationItem = document.createElement("div");
                paginationItem.id = `page-jump_${i - 1}`;
                const tempItem = document.createElement("a");
                tempItem.href = "#";
                tempItem.classList.add("prevent-select", "page");
                tempItem.innerText = showPages[i - 1];
                tempItem.addEventListener("click", (e) => {
                    e.preventDefault();
                    this.gotoPage(parseInt(e.target.innerHTML));
                });
                paginationItem.appendChild(tempItem);

                if (showPages[i - 1] === CONFIG.VARS.CURRENT_PAGE) {
                    paginationItem.classList.add("active");
                    paginationItem.children[0].classList.add("active");
                }
                paginationList.appendChild(paginationItem);
            }

            // Add a next page button
            if (showPages[i - 1] === CONFIG.VARS.TOTAL_PAGES) {
                const paginationItem_next = document.createElement("div");
                paginationItem_next.id = "page-next";
                const tempItem = document.createElement("a");
                tempItem.href = "#";
                tempItem.addEventListener("click", (e) => {
                    e.preventDefault();
                    this.gotoNextPage();
                });
                tempItem.classList.add("prevent-select", "page");
                tempItem.innerText = "»";
                paginationItem_next.appendChild(tempItem);

                if (CONFIG.VARS.EPUB_SESSION?.isOriginal ? !CONFIG.VARS.EPUB_SESSION.canMove(1) : CONFIG.VARS.CURRENT_PAGE === CONFIG.VARS.TOTAL_PAGES && !this.hasNextEpubChapter()) {
                    paginationItem_next.classList.add("disabled-btn");
                }
                paginationList.appendChild(paginationItem_next);
            }
        }

        // If there was an existing processing indicator, add it to the new pagination list
        if (existingProcessing) {
            paginationList.appendChild(existingProcessing);
        }

        CONFIG.DOM_ELEMENT.PAGINATION_CONTAINER.appendChild(paginationList);
    },

    /**
     * Returns an array of page numbers for pagination, with gaps represented by 0.
     * Credit: https://stackoverflow.com/questions/46382109/limit-the-number-of-visible-pages-in-pagination
     * @param {number} totalPages - Total number of pages.
     * @param {number} currentPage - Current page number.
     * @param {number} maxLength - Maximum length of the pagination array.
     * @param {boolean} duringProcessing - Whether the pagination is during processing.
     * @returns {number[]} An array of page numbers with gaps represented by 0.
     * @throws {Error} If maxLength is less than 5.
     * @private
     */
    _getPageList(totalPages, currentPage, maxLength, duringProcessing = false) {
        if (maxLength < 5) {
            throw new Error("maxLength must be at least 5");
        }

        const range = (start, end) => Array.from({ length: end - start + 1 }, (_, i) => i + start);

        const sideWidth = maxLength < 9 ? 1 : 2;
        const leftWidth = Math.floor((maxLength - sideWidth * 2 - 3) / 2);
        const rightWidth = Math.floor((maxLength - sideWidth * 2 - 2) / 2);

        // Handle different cases for generating the page list
        if (totalPages <= maxLength) {
            return range(1, totalPages);
        }

        if (currentPage <= maxLength - sideWidth - 1 - rightWidth) {
            const pageList = [
                ...range(1, maxLength - sideWidth - 1),
                0,
                ...range(totalPages - sideWidth + 1, totalPages),
            ];
            const pageList_duringProcessing = [...range(1, maxLength - sideWidth - 1), 0];
            return duringProcessing ? pageList_duringProcessing : pageList;
        }

        if (currentPage >= totalPages - sideWidth - 1 - rightWidth) {
            const pageList = [
                ...range(1, sideWidth),
                0,
                ...range(totalPages - sideWidth - 1 - rightWidth - leftWidth, totalPages),
            ];
            const pageList_duringProcessing = [...range(1, sideWidth), 0];
            return duringProcessing ? pageList_duringProcessing : pageList;
        }

        const pageList = [
            ...range(1, sideWidth),
            0,
            ...range(currentPage - leftWidth, currentPage + rightWidth),
            0,
            ...range(totalPages - sideWidth + 1, totalPages),
        ];
        const pageList_duringProcessing = [
            ...range(1, sideWidth),
            0,
            ...range(currentPage - leftWidth, currentPage + rightWidth),
            0,
        ];
        return duringProcessing ? pageList_duringProcessing : pageList;
    },

    /**
     * Updates the column layout based on screen aspect ratio
     * @private
     */
    _updateColumnLayout() {
        const contentElement = CONFIG.DOM_ELEMENT.CONTENT_CONTAINER;
        const aspectRatio = window.innerWidth / window.innerHeight;
        // console.log("aspectRatio: ", aspectRatio);

        if (aspectRatio > 22 / 9) {
            contentElement.className = "columns-2";
        } else {
            contentElement.className = "columns-1";
        }
    },

    /**
     * Navigates to the previous page
     * @param {boolean} toBottom - Whether to scroll to the bottom of the page
     * @returns {boolean} - True if the page was navigated to, false otherwise
     * @public
     */
    gotoPrevPage(toBottom = false) {
        if (CONFIG.VARS.EPUB_SESSION?.isOriginal) return CONFIG.VARS.EPUB_SESSION.move(-1);
        if (CONFIG.VARS.CURRENT_PAGE > 1) {
            this.gotoPage(CONFIG.VARS.CURRENT_PAGE - 1, toBottom ? "bottom" : "top");
            return true;
        }
        const epub = CONFIG.VARS.EPUB_SESSION;
        if (epub?.index > 0) {
            epub.show(epub.index - 1, undefined, toBottom);
            return true;
        }
        return false;
    },

    /**
     * Navigates to the next page
     * @param {boolean} toBottom - Whether to scroll to the bottom of the page
     * @returns {boolean} - True if the page was navigated to, false otherwise
     * @public
     */
    gotoNextPage(toBottom = false) {
        if (CONFIG.VARS.EPUB_SESSION?.isOriginal) return CONFIG.VARS.EPUB_SESSION.move(1);
        if (CONFIG.VARS.CURRENT_PAGE < CONFIG.VARS.TOTAL_PAGES) {
            this.gotoPage(CONFIG.VARS.CURRENT_PAGE + 1, toBottom ? "bottom" : "top");
            return true;
        }
        const epub = CONFIG.VARS.EPUB_SESSION;
        if (this.hasNextEpubChapter()) {
            epub.show(epub.index + 1);
            return true;
        }
        return false;
    },

    hasNextEpubChapter() {
        const epub = CONFIG.VARS.EPUB_SESSION;
        return Boolean(epub && epub.index < epub.chapters.length - 1);
    },

    /**
     * Navigates to a specific page and handles scroll behavior
     * @param {number} page - The target page number
     * @param {string} scrollTo - Where to scroll after page change ('top' or 'bottom')
     * @param {boolean} [saveHistory=true] - Save progress for explicit navigation, not restoration
     * @public
     */
    gotoPage(page, scrollTo = "top", saveHistory = true) {
        if (CONFIG.VARS.EPUB_SESSION?.isOriginal) return CONFIG.VARS.EPUB_SESSION.show(page - 1);
        CONFIG.VARS.CURRENT_PAGE = isNaN(page)
            ? CONFIG.VARS.CURRENT_PAGE
            : Math.max(1, Math.min(page, CONFIG.VARS.TOTAL_PAGES));
        this.showCurrentPageContent();
        this.generatePagination();

        if (scrollTo === "top") {
            window.scrollTo({ top: 0, behavior: "instant" });
        } else if (scrollTo === "bottom") {
            window.scrollTo({
                top: document.body.scrollHeight,
                behavior: "instant",
            });
        }
        GetScrollPositions(saveHistory, true);
    },

    /**
     * Handles page number input field events (Enter key)
     * @param {Event} e - The keypress event object
     * @param {string} scrollTo - Where to scroll after page change ('top' or 'bottom')
     * @public
     */
    gotoPageInputField(e, scrollTo = "top") {
        if (e.key === "Enter") {
            let pageNumberInput = e.target.value;
            const page = parseInt(pageNumberInput);

            // Validate and set the current page within bounds
            CONFIG.VARS.CURRENT_PAGE = isNaN(page)
                ? CONFIG.VARS.CURRENT_PAGE
                : Math.max(1, Math.min(page, CONFIG.VARS.TOTAL_PAGES));

            // Update content and pagination
            this.showCurrentPageContent();
            this.generatePagination();

            // Handle scrolling based on the scrollTo parameter
            if (scrollTo === "top") {
                setTimeout(() => {
                    window.scrollTo({ top: 0, behavior: "instant" });
                }, 10);
            } else if (scrollTo === "bottom") {
                window.scrollTo({
                    top: document.body.scrollHeight,
                    behavior: "instant",
                });
            }

            // Get current scroll positions
            GetScrollPositions();
        }
    },

    /**
     * Navigates to a specific line number in the text
     * @param {number} lineNumber - The target line number to navigate to
     * @param {boolean} isTitle - Whether the line is a title (affects scroll behavior)
     * @returns {number} 0 if successful, -1 if failed
     * @param {boolean} [saveHistory=true] - Save progress for explicit navigation, not restoration
     * @public
     */
    async gotoLine(lineNumber, isTitle = true, saveHistory = true) {
        if (CONFIG.VARS.EPUB_SESSION?.isOriginal) return CONFIG.VARS.EPUB_SESSION.seekLine(lineNumber) ? 0 : -1;
        const filename = CONFIG.VARS.BOOK_ID;
        const chunks = CONFIG.VARS.FILE_CONTENT_CHUNKS;
        const isCurrent = () => filename === CONFIG.VARS.BOOK_ID && chunks === CONFIG.VARS.FILE_CONTENT_CHUNKS;
        // Find the page number to jump to
        // console.log(`lineNumber: ${lineNumber}, isTitle: ${isTitle}`);

        const needToGoPage = pageForLine(lineNumber, CONFIG.VARS.PAGE_BREAKS, CONFIG.VARS.TOTAL_PAGES);
        // console.log("needToGoPage: ", needToGoPage);
        if (needToGoPage !== CONFIG.VARS.CURRENT_PAGE) {
            this.gotoPage(needToGoPage, "top", saveHistory);
        }

        if (isTitle) {
            // Set the current title in the TOC as active
            await setChapterTitleActive(lineNumber);
                if (!isCurrent()) return -1;

            CONFIG.VARS.GOTO_TITLE_CLICKED = true;
            // console.log("gotoTitle_Clicked: ", CONFIG.VARS.GOTO_TITLE_CLICKED);
        } else {
            // scroll to the particular line
            const line = CONFIG.DOM_ELEMENT.GET_LINE(lineNumber);
            try {
                // console.log("line.tagName: ", line.tagName);
                if (line && line.tagName === "H2") {
                    // Add the following line because we no longer use in-line onclick event
                    line.scrollIntoView({ behavior: "instant", block: "start" });
                    // scroll back 3.2em to show the title and margin
                    // line-height:1.6em;
                    // margin-top:1.6em;
                    const scrollBackPx = this.EM_IN_PX_CONTENT * 3;
                    // console.log("scrollBackPx: ", scrollBackPx);
                    window.scrollBy(0, -scrollBackPx);
                    await setChapterTitleActive(lineNumber);
                if (!isCurrent()) return -1;
                } else if (line) {
                    line.scrollIntoView({ behavior: "instant", block: "start" });
                } else {
                    console.log(`Error: No element with id 'line${lineNumber}' found.`);
                    return -1;
                }
            } catch (error) {
                console.log(`Error: Unable to scroll to line line${lineNumber}.`);
                return -1;
            }
        }

        // Remember the line number in history
        if (!isCurrent()) return -1;
        if (saveHistory) setHistory(filename, lineNumber);
        return 0;
    },

    /**
     * Navigates to the previous chapter
     * @public
     */
    async gotoPrevChapter() {
        if (CONFIG.VARS.EPUB_SESSION?.isOriginal) return CONFIG.VARS.EPUB_SESSION.move(-1);
        try {
            const epub = CONFIG.VARS.EPUB_SESSION;
            if (epub) return await epub.show(epub.index - 1);
            // const allTitles = CONFIG.VARS.ALL_TITLES;
            const currentTitleIndex = this._getCurrentChapterIndex();
            // console.log("currentTitleIndex: ", currentTitleIndex);
            // console.log("current title: ", allTitles[currentTitleIndex]);

            if (currentTitleIndex > 0) {
                await this._navigateToChapter(currentTitleIndex - 1);
            }
        } catch (error) {
            console.error("Error navigating to previous chapter:", error);
            return;
        }
    },

    /**
     * Navigates to the next chapter
     * @public
     */
    async gotoNextChapter() {
        if (CONFIG.VARS.EPUB_SESSION?.isOriginal) return CONFIG.VARS.EPUB_SESSION.move(1);
        try {
            const epub = CONFIG.VARS.EPUB_SESSION;
            if (epub) return await epub.show(epub.index + 1);
            const allTitles = CONFIG.VARS.ALL_TITLES;
            const currentTitleIndex = this._getCurrentChapterIndex();
            // console.log("currentTitleIndex: ", currentTitleIndex);
            // console.log("current title: ", allTitles[currentTitleIndex]);

            if (currentTitleIndex < allTitles.length - 1) {
                await this._navigateToChapter(currentTitleIndex + 1);
            }
        } catch (error) {
            console.error("Error navigating to next chapter:", error);
            return;
        }
    },

    /**
     * Gets the current chapter index
     * @returns {number} The current chapter index
     * @private
     */
    _getCurrentChapterIndex() {
        const [startIndex, endIndex] = this._getCurrentPageIndices();
        if (startIndex === -1 || endIndex === -1) {
            throw new Error("Invalid page indices");
        }
        // console.log("startIndex: ", startIndex, "endIndex: ", endIndex);

        let currentTitleIndIndex = CONFIG.VARS.ACTIVE_TITLE;
        if (currentTitleIndIndex === -1 || typeof currentTitleIndIndex !== "number") {
            currentTitleIndIndex = getCurrentTitleLineNumber(startIndex);
            if (currentTitleIndIndex === -1 || typeof currentTitleIndIndex !== "number") {
                throw new Error("No active title found");
            }
        }
        // console.log("currentTitleIndIndex: ", currentTitleIndIndex);

        return CONFIG.VARS.ALL_TITLES_IND[currentTitleIndIndex];
    },

    /**
     * Navigates to a specific chapter
     * @param {number} targetIndex - The index of the target chapter
     * @private
     */
    async _navigateToChapter(targetIndex) {
        const allTitles = CONFIG.VARS.ALL_TITLES;
        const targetTitle = allTitles[targetIndex];
        const targetTitleLineNumber = parseInt(targetTitle[1]);
        // console.log("targetTitle: ", targetTitle);
        // console.log("targetTitleLineNumber: ", targetTitleLineNumber);
        await this.gotoChapterTitleLine(targetTitleLineNumber);
    },

    /**
     * Navigates to the chapter title line and scrolls to its position
     * @param {number} lineNum - The target line number to navigate to
     * @private
     */
    async gotoChapterTitleLine(lineNum) {
        if (!isNaN(lineNum)) {
            // Plain (non-async) executor: a gotoLine rejection now rejects
            // this promise instead of being silently swallowed.
            const bookId = CONFIG.VARS.BOOK_ID;
            const chunks = CONFIG.VARS.FILE_CONTENT_CHUNKS;
            await new Promise((resolve, reject) => {
                this.gotoLine(lineNum).then(result => {
                    // Wait for next frame to ensure DOM is updated
                    requestAnimationFrame(() => {
                        if (result === -1 || bookId !== CONFIG.VARS.BOOK_ID || chunks !== CONFIG.VARS.FILE_CONTENT_CHUNKS) return resolve();
                        const line = CONFIG.DOM_ELEMENT.GET_LINE(lineNum);
                        if (!line) return resolve();
                        const top = line.offsetTop;
                        const style = line.currentStyle || window.getComputedStyle(line);
                        const top_margin = parseFloat(style.marginTop);
                        // console.log("top: ", top, "top_margin: ", top_margin);
                        window.scrollTo(0, top - top_margin, { behavior: "instant" });
                        resolve();
                    });
                }, reject);
            });
        }
    },

    /**
     * Toggles infinite scroll mode
     * @public
     */
    toggleInfiniteScroll() {
        if (CONFIG.CONST_CONFIG.INFINITE_SCROLL_MODE) {
            this._initializePageScroll();
        } else {
            this._destroyPageScroll();
        }
    },

    /**
     * Initializes the page scroll event listener for infinite scroll mode
     * @private
     */
    _initializePageScroll() {
        // Destroy existing scroll event listener
        this._destroyPageScroll();

        // State
        let additionalScroll = 0;
        let isPageChanging = false;
        let lastScrollEvent = 0;
        let scrollTimeout = null;
        let lastDeltaYs = [];
        const deltaYHistorySize = 3;
        const significantDeltaY = 20;
        const scrollBuffer = 5;

        // Initialize message indicator
        const messageIndicator = new MessageIndicator({
            container: CONFIG.DOM_ELEMENT.MESSAGE_INDICATOR,
            messages: {
                next_scroll: {
                    icon: ICONS.SCROLL_BOTTOM,
                    textId: "messageIndicator-next_scroll",
                },
                prev_scroll: {
                    icon: ICONS.SCROLL_TOP,
                    textId: "messageIndicator-prev_scroll",
                },
                next_release: {
                    icon: ICONS.SCROLL_RIGHT,
                    textId: "messageIndicator-next_release",
                },
                prev_release: {
                    icon: ICONS.SCROLL_LEFT,
                    textId: "messageIndicator-prev_release",
                },
                cancel: {
                    icon: ICONS.CANCEL,
                    textId: "messageIndicator-cancel",
                },
            },
            autoHideDuration: 500,
        });

        // Helper functions
        const updateDeltaYHistory = (deltaY) => {
            lastDeltaYs.push(Math.abs(deltaY));
            if (lastDeltaYs.length > deltaYHistorySize) {
                lastDeltaYs.shift();
            }
        };

        const isScrollPositionAtEdge = () => {
            const scrollTop = getScrollY();
            const metrics =
                typeof window.__getScrollMetrics__ === "function"
                    ? window.__getScrollMetrics__()
                    : {
                          scrollHeight: document.documentElement.scrollHeight,
                          offsetHeight: document.documentElement.offsetHeight,
                          clientHeight: document.documentElement.clientHeight,
                      };
            const scrollHeight = Math.max(metrics.scrollHeight, metrics.offsetHeight, metrics.clientHeight);
            const offsetHeight = window.innerHeight;

            return {
                isAtBottom: scrollTop + offsetHeight >= scrollHeight - scrollBuffer,
                isAtTop: scrollTop <= scrollBuffer,
            };
        };

        const isActivelyScrolling = () =>
            lastDeltaYs.length === deltaYHistorySize && lastDeltaYs.some((delta) => delta > significantDeltaY);

        const handlePageTurn = (isAtBottom) => {
            // Clear any existing scroll timeout
            if (scrollTimeout) {
                clearTimeout(scrollTimeout);
                scrollTimeout = null;
            }

            // Hide the message indicator
            messageIndicator.hide();

            // Set the page changing flag
            isPageChanging = true;

            // Disable scrolling
            disableScroll();

            // Reset the deltaY history
            lastDeltaYs = [];

            // Animate the page turn
            requestAnimationFrame(() => {
                // Perform the page turn
                if (isAtBottom) {
                    this.gotoNextPage();
                } else {
                    this.gotoPrevPage(true);
                }

                // Enable scrolling
                enableScroll();

                // Reset the page changing flag
                isPageChanging = false;
            });
        };

        const handleWheelEvent = (e) => {
            // Prevent scroll events when keyboard navigation is active or page is changing
            if (window.isKeyboardNavigation || isPageChanging) {
                e.preventDefault();
                return;
            }

            // Prevent scroll events when the mouse is not over the content container
            if (!isElementInContainer(e.target, CONFIG.DOM_ELEMENT.CONTENT_CONTAINER)) {
                return;
            }

            updateDeltaYHistory(e.deltaY);

            if (scrollTimeout) {
                clearTimeout(scrollTimeout);
                enableScroll();
            }

            const currentTime = Date.now();
            let { isAtBottom, isAtTop } = isScrollPositionAtEdge();
            const isScrollingDown = e.deltaY > 0;
            const isScrollingUp = e.deltaY < 0;
            if (isAtBottom === true && isAtTop === true) {
                isAtBottom = isScrollingDown;
                isAtTop = isScrollingUp;
            }
            // console.log({
            //     isAtBottom,
            //     isAtTop,
            //     isScrollingDown,
            //     isScrollingUp,
            // });

            // Check if the cancel state needs to be displayed
            if ((isAtBottom && !isScrollingDown) || (isAtTop && !isScrollingUp)) {
                if (messageIndicator.isActive) {
                    messageIndicator.show("cancel");
                    // messageIndicator.hide();
                }
                additionalScroll = 0;
                enableScroll();
                return;
            }

            // Reset additionalScroll only when not at the edge or changing direction
            if ((!isAtBottom && !isAtTop) || currentTime - lastScrollEvent > 2000) {
                if (messageIndicator.isActive) {
                    messageIndicator.show("cancel");
                    // messageIndicator.hide();
                }
                additionalScroll = 0;
                enableScroll();
            } else {
                additionalScroll += Math.abs(e.deltaY);
            }

            lastScrollEvent = currentTime;

            if ((isAtBottom && isScrollingDown) || (isAtTop && isScrollingUp)) {
                const threshold = CONFIG.CONST_CONFIG.INFINITE_SCROLL_EASY_MODE ? 200 : CONFIG.CONST_CONFIG.INFINITE_SCROLL_MODE_THRESHOLD;
                if (additionalScroll > threshold) {
                    if (
                        (isAtBottom && (CONFIG.VARS.CURRENT_PAGE < CONFIG.VARS.TOTAL_PAGES || this.hasNextEpubChapter())) ||
                        (isAtTop && (CONFIG.VARS.CURRENT_PAGE > 1 || CONFIG.VARS.EPUB_SESSION?.index > 0))
                    ) {
                        messageIndicator.show(isAtBottom ? "next_release" : "prev_release");

                        disableScroll();
                        scrollTimeout = setTimeout(() => {
                            handlePageTurn(isAtBottom);
                        }, 300);
                    }
                }
                // else {
                //     messageIndicator.show(isAtBottom ? "next_scroll" : "prev_scroll");
                // }
            } else {
                if (messageIndicator.isActive) {
                    messageIndicator.show("cancel");
                    // messageIndicator.hide();
                }
                additionalScroll = 0;
                enableScroll();
            }
        };

        // Main wheel event handler
        this.SCROLL_EVENT_LISTENER = handleWheelEvent;
        document.addEventListener("wheel", this.SCROLL_EVENT_LISTENER, { passive: false });
    },

    /**
     * Destroys the page scroll event listener for infinite scroll mode
     * @private
     */
    _destroyPageScroll() {
        if (this.SCROLL_EVENT_LISTENER) {
            document.removeEventListener("wheel", this.SCROLL_EVENT_LISTENER, { passive: false });
            this.SCROLL_EVENT_LISTENER = null;
        }
    },
};

/**
 * Initializes the reader by setting up event listeners and other configurations
 * @public
 */
const handleTitleNavigation = (event) => {
    if (Number.isInteger(event.detail?.lineNumber)) {
        const finish = beginReadingJump();
        reader.gotoChapterTitleLine(event.detail.lineNumber).then(finish).catch(console.error);
    }
};

export function initReader() {
    const content = CONFIG.DOM_ELEMENT.CONTENT_CONTAINER;
    content.removeEventListener("reader-title-navigation", handleTitleNavigation);
    content.addEventListener("reader-title-navigation", handleTitleNavigation);
    // Save after native scrolling actually moved the viewport. A wheel callback can run
    // before paint, and must not treat a previous TOC jump as the user's new position.
    let manualScroll = null, progressFrame = 0;
    const markManualScroll = () => {
        if (CONFIG.VARS.INIT || !CONFIG.VARS.IS_BOOK_OPENED || CONFIG.VARS.EPUB_SESSION?.isOriginal) return;
        manualScroll = {
            book: CONFIG.VARS.BOOK_ID,
            chunks: CONFIG.VARS.FILE_CONTENT_CHUNKS,
            page: CONFIG.VARS.CURRENT_PAGE,
            expires: performance.now() + 1500,
        };
    };
    const cancelManualScroll = () => { manualScroll = null; };
    document.addEventListener("pointerdown", cancelManualScroll, true);
    document.addEventListener("keydown", cancelManualScroll, true);
    content.addEventListener("touchmove", (event) => {
        if (event.isTrusted) markManualScroll();
    }, { passive: true });
    content.addEventListener("scroll", () => {
        if (!manualScroll || progressFrame) return;
        progressFrame = requestAnimationFrame(() => {
            progressFrame = 0;
            const manual = manualScroll;
            if (manual && performance.now() <= manual.expires && CONFIG.VARS.IS_BOOK_OPENED && !CONFIG.VARS.INIT &&
                manual.book === CONFIG.VARS.BOOK_ID && manual.chunks === CONFIG.VARS.FILE_CONTENT_CHUNKS &&
                manual.page === CONFIG.VARS.CURRENT_PAGE && content.style.visibility === "visible") {
                GetScrollPositions(true, true);
            }
        });
    }, { passive: true });

    /**
     * Handle scroll events for reading progress
     */
    document.addEventListener(
        "wheel",
        (e) => {
            const { target } = e;
            const { CONTENT_CONTAINER, TOC_CONTAINER } = CONFIG.DOM_ELEMENT;
            const popups = document.getElementsByClassName("custom-popup");

            // Handle scroll events for the popup window
            if (isElementInContainer(target, popups)) {
                // Get the popup window that contains the target
                const popup = document.getElementById("swal2-html-container");

                // Check if scrolling is needed
                const buffer = 5;
                const isAtTop = popup.scrollTop === 0 && e.deltaY < 0;
                const isAtBottom = popup.scrollTop + popup.clientHeight >= popup.scrollHeight - buffer && e.deltaY > 0;

                // If at the edge, prevent default behavior to prevent scroll passing
                if (isAtTop || isAtBottom) {
                    e.preventDefault();
                }

                e.stopPropagation();
                return;
            }

            // Allow scroll events for the content container and TOC container
            if (isElementInContainer(target, [CONTENT_CONTAINER, TOC_CONTAINER])) {
                if (e.isTrusted && isElementInContainer(target, CONTENT_CONTAINER)) markManualScroll();
                return;
            }

            // Otherwise, prevent the scroll
            e.preventDefault();
        },
        { passive: false }
    );

    /**
     * Handle wheel events for page scrolling
     */
    window.isKeyboardNavigation = false;
    cbReg.add("toggleInfiniteScroll", () => {
        reader.toggleInfiniteScroll();
    });

    /**
     * Handle show line numbers toggle
     */
    cbReg.add("toggleShowLineNumbers", () => {
        const content = CONFIG.DOM_ELEMENT.CONTENT_CONTAINER;
        if (CONFIG.CONST_CONFIG.SHOW_LINE_NUMBERS) {
            content.setAttribute("data-show-line-num", "true");
        } else {
            content.removeAttribute("data-show-line-num");
        }
    });

    /**
     * Handle reader mode change (book/log/auto)
     */
    cbReg.add("applyReaderMode", () => {
        const container = document.querySelector(".sidebar-splitview-container");
        const content = CONFIG.DOM_ELEMENT.CONTENT_CONTAINER;
        // Read from live setting first, fall back to auto-detect value from file-handler.js
        if (CONFIG.CONST_CONFIG.LOG_MODE || CONFIG.VARS.IS_LOG_MODE) {
            container?.setAttribute("data-reader-mode", "log");
            content.setAttribute("data-reader-mode", "log");
        } else {
            container?.removeAttribute("data-reader-mode");
            content.removeAttribute("data-reader-mode");
        }
    });

    /**
     * Handle keyboard navigation
     */
    document.onkeydown = async (e) => {
        if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        // Input widgets and open menus own the keyboard. Ordinary toolbar buttons
        // do not bind arrows, so returning focus to one must not disable reading.
        if (e.target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable=false]), " +
            "[role=menu], [role=listbox], [role=combobox], [role=slider], " +
            "dialog, [role=dialog], #searchDlg, #goLineDlg, #reader-bookmarks[open]")) return;
        const dropzone = CONFIG.DOM_ELEMENT.DROPZONE;
        if (!(isVariableDefined(dropzone) && dropzone.style.visibility === "hidden")) {
            return;
        }

        // In publisher layout PgUp/PgDn follow the text; arrows still jump by spine item.
        // Do not throttle in-chapter taps or send a held key into the host during a load.
        const epub = CONFIG.VARS.EPUB_SESSION;
        if (epub?.isOriginal && (e.key === "PageUp" || e.key === "PageDown")) {
            const previous = e.key === "PageUp";
            if (!CONFIG.CONST_CONFIG.SHORTCUTS[previous ? "page_up" : "page_down"] ||
                e.target?.closest?.("audio, video")) return;
            e.preventDefault();
            await epub.turnScreen(previous ? -1 : 1);
            return;
        }

        if (window.isKeyboardNavigation) return;

        /**
         * Handle navigation for each key
         * @param {Event} e - The event object
         * @param {Function} action - The action to perform
         */
        const handleNavigation = async (e, action) => {
            e.preventDefault();
            window.isKeyboardNavigation = true;
            try {
                await action();
            } finally {
                // Use setTimeout to ensure the flag is eventually reset
                setTimeout(() => {
                    window.isKeyboardNavigation = false;
                }, 150);
            }
        };

        const navigationMap = {
            ArrowLeft: (e) => {
                    return CONFIG.CONST_CONFIG.SHORTCUTS.arrow_left ? handleNavigation(e, () => CONFIG.VARS.EPUB_SESSION?.rtl ? reader.gotoNextPage() : reader.gotoPrevPage(true)) : null;
            },
            ArrowRight: (e) => {
                    return CONFIG.CONST_CONFIG.SHORTCUTS.arrow_right ? handleNavigation(e, () => CONFIG.VARS.EPUB_SESSION?.rtl ? reader.gotoPrevPage(true) : reader.gotoNextPage()) : null;
            },
            PageUp: (e) =>
                CONFIG.CONST_CONFIG.SHORTCUTS.page_up ? handleNavigation(e, () => reader.gotoPrevChapter()) : null,
            PageDown: (e) =>
                CONFIG.CONST_CONFIG.SHORTCUTS.page_down ? handleNavigation(e, () => reader.gotoNextChapter()) : null,
            Escape: (e) => {
                if (CONFIG.CONST_CONFIG.SHORTCUTS.esc) {
                    e.preventDefault();
                    cbReg.go("resetUI", {
                        refreshBookshelf: true,
                        hardRefresh: true,
                        sortBookshelf: true,
                        inFileProcessingCallback: false,
                    });
                }
            },
            f: (e) => {
                e.preventDefault();
                search.showDialog();
            },
            g: (e) => {
                e.preventDefault();
                goLine.showDialog(line => reader.gotoLine(line, false));
            },
        };

        const action = navigationMap[e.key];
        if (action) {
            await action(e);
        }
    };

    const progressBar = CONFIG.DOM_ELEMENT.PROGRESS_BAR;
    if (progressBar) {
        const progress = CONFIG.DOM_ELEMENT.PROGRESS_CONTAINER;
        const sidebar = progress.parentElement;
        const sidebarFrame = sidebar.closest(".sidebar-splitview-sidebar");
        const inline = document.getElementById("reader-inline-progress");
        const narrow = matchMedia("(max-width: 640px)");
        const placeProgressBar = () => {
            const parent = narrow.matches || sidebarFrame.clientWidth < 110 ? inline : sidebar;
            if (progress.parentElement === parent) return;
            const focused = document.activeElement === progressBar;
            parent.append(progress);
            if (focused) progressBar.focus({ preventScroll: true });
        };
        narrow.addEventListener("change", placeProgressBar);
        new ResizeObserver(placeProgressBar).observe(sidebarFrame);
        placeProgressBar();

        const seek = (value) => {
            progressBar.setAttribute("aria-valuetext", Number(value.toFixed(1)) + "%");
            if (CONFIG.VARS.EPUB_SESSION?.isOriginal) {
                CONFIG.VARS.EPUB_SESSION.showProgress(value);
                return;
            }
            const chunks = CONFIG.VARS.FILE_CONTENT_CHUNKS;
            if (!Number.isFinite(value) || !chunks.length) return;
            const target = Math.round(((chunks.length - 1) * value) / 100);
            const page = pageForLine(target, CONFIG.VARS.PAGE_BREAKS, CONFIG.VARS.TOTAL_PAGES);
            if (page !== CONFIG.VARS.CURRENT_PAGE) reader.gotoPage(page, "top", false);
            const content = CONFIG.DOM_ELEMENT.CONTENT_CONTAINER;
            // Rendered pages can omit empty lines. Use the closest visible line on the target page.
            const line = CONFIG.DOM_ELEMENT.GET_LINE(target) ??
                Array.from(content.children).reduce((closest, node) => {
                    if (!node.id.startsWith("line")) return closest;
                    return !closest || Math.abs(Number(node.id.slice(4)) - target) <
                        Math.abs(Number(closest.id.slice(4)) - target) ? node : closest;
                }, null);
            const top = value === 0 ? 0 : value === 100 ? content.scrollHeight : line ?
                content.scrollTop + line.getBoundingClientRect().top - content.getBoundingClientRect().top :
                content.scrollTop;
            content.scrollTo({ top, behavior: "instant" });
            const isEndpoint = value === 0 || value === 100;
            pinReadingProgress(!isEndpoint && line ? Number(line.id.slice(4)) : target);
            GetScrollPositions(true, true);
        };
        // Commit after the pointer gesture so scrolling cannot move the thumb underneath it.
        progressBar.addEventListener("input", () => {
            progressBar.setAttribute("aria-valuetext", progressBar.value + "%");
            if (CONFIG.VARS.EPUB_SESSION?.isOriginal) seek(progressBar.valueAsNumber);
        });
        let mouseSeek = null;
        progressBar.addEventListener("mousedown", (event) => {
            if (event.button !== 0 || CONFIG.VARS.EPUB_SESSION?.isOriginal) return;
            mouseSeek = { x: event.clientX, chunks: CONFIG.VARS.FILE_CONTENT_CHUNKS };
        });
        window.addEventListener("blur", () => { mouseSeek = null; });
        window.addEventListener("mouseup", (event) => {
            if (event.button !== 0 || !mouseSeek) return;
            const gesture = mouseSeek;
            const x = event.clientX;
            // Gecko can dispatch change before the drag ends. Applying the book's
            // resolved value there rewrites the native thumb during its gesture.
            requestAnimationFrame(() => {
                if (mouseSeek !== gesture) return;
                mouseSeek = null;
                if (gesture.chunks !== CONFIG.VARS.FILE_CONTENT_CHUNKS) return;
                const rect = progressBar.getBoundingClientRect();
                if (!rect.width) return;
                const padding = 8; // Half the native thumb, so both ends remain reachable.
                const value = Math.abs(x - gesture.x) < 3 ? progressBar.valueAsNumber :
                    Math.max(0, Math.min(100, ((x - rect.left - padding) / Math.max(1, rect.width - padding * 2)) * 100));
                seek(value);
            });
        });
        progressBar.addEventListener("change", () => {
            if (!mouseSeek && !CONFIG.VARS.EPUB_SESSION?.isOriginal) seek(progressBar.valueAsNumber);
        });
        progressBar.addEventListener("keydown", (event) => {
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            const key = event.key;
            const steps = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 };
            if (key !== "Home" && key !== "End" && !Object.hasOwn(steps, key)) return;
            event.preventDefault();
            const value = key === "Home" ? 0 : key === "End" ? 100 :
                Math.max(0, Math.min(100, progressBar.valueAsNumber + steps[key]));
            // Even on short books where 1% is less than one line, let arrow keys move at least one line.
            const lines = CONFIG.VARS.FILE_CONTENT_CHUNKS.length - 1;
            const step = steps[key];
            const minimum = !CONFIG.VARS.EPUB_SESSION?.isOriginal && step && lines >= 1 && lines < 100 ?
                Math.max(0, Math.min(100, progressBar.valueAsNumber + Math.sign(step) * 100 / lines)) : value;
            seek(step && Math.abs(minimum - progressBar.valueAsNumber) > Math.abs(value - progressBar.valueAsNumber) ? minimum : value);
        });
    }

    /**
     * Handle TOC hover events for title display
     */
    const handleActiveTitles = (isEntering) => {
        CONFIG.VARS.IS_MOUSE_INSIDE_TOC_CONTENT = isEntering;
        const allActiveTitles = CONFIG.DOM_ELEMENT.TOC_CONTAINER.querySelectorAll(
            ".chapter-title-container.toc-active"
        );

        allActiveTitles.forEach((title) => {
            const curTitleID = title.id.split("_").pop();
            if (isEntering) {
                showOriginalTitle(curTitleID);
            } else {
                showShortenedTitle(curTitleID, 2000);
            }
        });
    };
    const tocContent = CONFIG.DOM_ELEMENT.TOC_CONTAINER;
    tocContent.addEventListener("mouseenter", () => handleActiveTitles(true));
    tocContent.addEventListener("mouseleave", () => handleActiveTitles(false));

    /**
     * Update the font baseline offsets
     */
    if (window.fetchFontBaselineOffsetsPromise) {
        window.fetchFontBaselineOffsetsPromise.then(() => {
            cbReg.go("updateFontBaselineOffsets");
        });
    }
}
