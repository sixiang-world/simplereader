/**
 * @fileoverview EPUB Converter module for extracting content from EPUB files
 *
 * Converts EPUB files into SimpleTextReader's internal content structure
 * (FILE_CONTENT_CHUNKS + ALL_TITLES format) so all existing rendering,
 * pagination, TOC, and reading features work automatically.
 *
 * @module client/src/modules/epub/epub-converter
 */

import { Logger } from "../../../../shared/utils/logger.js";
import { CONST_PAGINATION } from "../../config/constants.js";
import { resolveEpubHref } from "../../../../shared/core/file/epub-path.js";
import { getEpubImageDimensions, serializeEpubSvg } from "../../../../shared/core/file/epub-dom.js";
import { isNumberedChineseHeading } from "../../../../shared/core/text/regex-rules.js";
import { sourceSignature } from "../../../../shared/core/text/source-position.js";
import { epubLimits, guardedEpubArchive, checkEpubAbort, checkEpubDocument, epubLimit, rethrowEpubControlError } from "../../../../shared/core/file/epub-budget.js";

const INLINE_TAGS = new Set(["em", "strong", "a", "b", "i", "u", "sub", "sup", "small",
    "mark", "span", "ruby", "rt", "rp", "rb", "rtc"]);


/**
 * @class EpubConverter
 * @description Converts EPUB files to SimpleTextReader content structure
 */
export class EpubConverter {
    static #logger = Logger.getLogger(EpubConverter, false);

    static async openPackage(file, options = {}, reportProgress = () => {}) {
        const { signal, archive } = options;
        const limits = epubLimits(options.limits);
        checkEpubAbort(signal);
        if (file.size > limits.maxFileBytes) throw epubLimit("compressed file exceeds budget");
        reportProgress("unzip");
        const zip = archive ? await archive(file, limits, signal)
            : guardedEpubArchive(await JSZip.loadAsync(await file.arrayBuffer()), limits, signal);
        reportProgress("container");
        const opfPath = await this.#parseContainer(zip);
        reportProgress("opf");
        const { metadata, manifest, spine, ncxId } = await this.#parseOpf(zip, opfPath);
        const coverDataUrl = await this.#extractCoverDataUrl(zip, metadata.coverHref, manifest, opfPath);
        reportProgress("toc");
        const tocEntries = await this.#parseToc(zip, manifest, opfPath, ncxId);
        const occurrences = new Map();
        const chapters = [];
        for (const item of spine) {
            const effective = this.#resolveSpineItem(item, manifest);
            if (!effective) continue;
            const path = this.#resolveHref(effective.href, opfPath);
            const occurrence = occurrences.get(path) ?? 0;
            occurrences.set(path, occurrence + 1);
            item.occurrence = occurrence;
            if (path) chapters.push({ path, occurrence, item });
        }
        return { zip, limits, metadata, manifest, spine, coverDataUrl, tocEntries, opfPath, chapters,
            parsedChapters: new Set(), linesParsed: 0, imagesParsed: 0 };
    }

    /**
     * Convert an EPUB File to SimpleTextReader content structure
     * @param {File} file - The EPUB file
     * @param {Function} [onProgress] - Callback(step, detail) for progress updates
     * @param {{signal?: AbortSignal, limits?: Object}} [options] - Cancellation and resource budgets
     * @returns {Promise<{source: Object, htmlLines: Array, titles: Array, titlesInd: Object, metadata: Object, spineBreaks: Array, spineRanges: Array, fileToLine: Object, fragmentToLine: Object, footnoteMap: Object, missingFiles: Array}>}
     *   spineBreaks is shifted (+1 for non-zero breaks) when a synthetic
     *   title page is prepended, so values stay aligned with htmlLines.
     *   spineRanges use decoded ZIP paths and [start, end) line ranges.
     *   fragmentToLine and footnoteMap use canonical "ZIP/path#id" keys.
     */
    static async convert(file, onProgress, options = {}) {
        const { signal } = options;
        const limits = epubLimits(options.limits);
        checkEpubAbort(signal);
        if (file.size > limits.maxFileBytes) throw epubLimit("compressed file exceeds budget");
        const reportProgress = (step, detail = "") => {
            if (typeof onProgress === "function") {
                try {
                    onProgress(step, detail);
                } catch (e) {
                    this.#logger.log("EPUB progress callback error:", e);
                }
            }
        };

        const t0 = performance.now();
        this.#logger.log("Starting conversion...");
        reportProgress("start");

        const book = options.package ?? await this.openPackage(file, options, reportProgress);
        const { zip, metadata, manifest, coverDataUrl, tocEntries, opfPath } = book;
        const chapterIndex = options.chapterIndex;
        const requested = book.chapters[chapterIndex];
        if (chapterIndex !== undefined && (!requested || !zip.file(requested.path))) {
            throw new Error(`Missing EPUB chapter: ${requested?.path ?? chapterIndex}`);
        }
        const spine = chapterIndex === undefined ? book.spine : [requested.item];

        // 5. Process spine items in order
        this.#logger.log("Processing spine...");
        reportProgress("spine", `${spine.length} items`);
        const { htmlLines, titles: spineTitles, spineBreaks, spineRanges, fileToLine, fragmentToLine, footnoteMap, missingFiles, imageCount } = await this.#processSpine(
            zip,
            spine,
            manifest,
            opfPath,
            (current, total) => reportProgress("spine-item", `${current}/${total}`),
            limits,
            signal,
            options.assetURL
        );
        if (chapterIndex !== undefined && missingFiles.length) throw new Error(`Missing EPUB chapter: ${missingFiles[0]}`);
        if (chapterIndex !== undefined && !book.parsedChapters.has(chapterIndex)) {
            if (book.linesParsed + htmlLines.length > limits.maxLines) throw epubLimit("too many content lines");
            if (book.imagesParsed + imageCount > limits.maxImages) throw epubLimit("too many images");
            book.linesParsed += htmlLines.length;
            book.imagesParsed += imageCount;
            book.parsedChapters.add(chapterIndex);
        }
        this.#logger.log(`Spine done: ${htmlLines.length} lines, ${spineTitles.length} titles, ${spineBreaks.length} spine breaks`);

        // 6. Build titles from NCX/TOC entries (using fileToLine mapping)
        //    Prefer NCX titles over auto-detected ones when available
        let titles;
        if (tocEntries.length > 0) {
            this.#logger.log(`Mapping ${tocEntries.length} TOC entries to line numbers...`);
            titles = [];
            const seenLines = new Set();
            for (const entry of tocEntries) {
                // parseToc has already resolved hrefs to zip-root absolute paths.
                const filePath = entry.path;
                const fragment = entry.fragment;
                // Prefer fragment-level mapping; fall back to file start
                let lineNum;
                if (fragment) {
                    lineNum = fragmentToLine[`${filePath}#${fragment}`];
                }
                if (lineNum === undefined) {
                    lineNum = fileToLine[filePath];
                }
                if (lineNum !== undefined && !seenLines.has(lineNum)) {
                    seenLines.add(lineNum);
                    titles.push([entry.label, lineNum, entry.label, false, entry.level ?? 0]);
                }
            }
            // Keep authored labels at matching locations and insert supplemental headings in reading order.
            for (const st of spineTitles) {
                if (!seenLines.has(st[1])) {
                    titles.push(st);
                    seenLines.add(st[1]);
                }
            }
            titles.sort((a, b) => a[1] - b[1]);
            this.#logger.log(`TOC mapping produced ${titles.length} titles (${tocEntries.length - titles.length} unmapped)`);
        } else {
            titles = spineTitles;
        }

        // 7. Synthetic title page if the EPUB doesn't start with a title
        const syntheticLines = [];
        const hasTitleAtStart = chapterIndex > 0 || (htmlLines.length > 0 && htmlLines[0].type === "title");
        if (!hasTitleAtStart && metadata.title) {
            const authorHtml = metadata.author ? `<p class="author">${this.#escapeHtml(metadata.author)}</p>` : "";
            syntheticLines.push({
                type: "title",
                tag: "div",
                content: `<h1>${this.#escapeHtml(metadata.title)}</h1>${authorHtml}`,
                charCount: (metadata.title + (metadata.author || "")).length,
                lineNumber: 0,
                elementType: "t",
                source: "epub",
                synthetic: true,
            });
            // Shift existing titles
            for (const title of titles) {
                title[1] += 1;
            }
            // Shift spine breaks to keep them aligned with the prepended
            // synthetic title page. Non-zero breaks move by +1; the implicit
            // break at 0 (first spine item) stays anchored to the new line 0.
            for (let i = 0; i < spineBreaks.length; i++) {
                if (spineBreaks[i] > 0) spineBreaks[i] += 1;
            }
            for (const key of Object.keys(fragmentToLine)) fragmentToLine[key] += 1;
            for (const key of Object.keys(fileToLine)) fileToLine[key] += 1;
            for (const range of spineRanges) { range.start += 1; range.end += 1; }
        }

        // 8. Synthetic end page. Text is supplied by CSS via the existing
        // --ui_endPage variable so it respects the current display language.
        syntheticLines.push({
            type: "title",
            tag: "div",
            content: "<h1 class=\"end-page\"></h1>",
            charCount: 0,
            lineNumber: htmlLines.length + syntheticLines.length,
            elementType: "t",
            source: "epub",
            synthetic: true,
        });

        // Prepend title page and append end page
        const adjustedHtmlLines = [...htmlLines];
        if (!hasTitleAtStart && metadata.title) {
            adjustedHtmlLines.unshift(syntheticLines[0]);
        }
        if (chapterIndex === undefined || chapterIndex === book.chapters.length - 1) {
            adjustedHtmlLines.push(syntheticLines[syntheticLines.length - 1]);
        }

        // Reassign line numbers sequentially
        for (let i = 0; i < adjustedHtmlLines.length; i++) {
            adjustedHtmlLines[i].lineNumber = i;
        }

        // 9. Build titlesInd
        this.#logger.log("Building titlesInd...");
        const titlesInd = {};
        for (let i = 0; i < titles.length; i++) {
            titlesInd[titles[i][1]] = i;
        }

        const elapsed = performance.now() - t0;
        this.#logger.log(`Conversion complete in ${elapsed.toFixed(0)}ms`);
        reportProgress("complete");
        return {
            source: { type: "epub", filename: file.name, size_bytes: file.size },
            htmlLines: adjustedHtmlLines,
            titles,
            titlesInd,
            metadata,
            coverDataUrl: coverDataUrl || null,
            spineBreaks,
            spineRanges,
            fileToLine,
            fragmentToLine,
            footnoteMap,
            missingFiles,
        };
    }

    // ──────────────────────────────────────────────
    //  Container & OPF parsing
    // ──────────────────────────────────────────────

    /**
     * Parse META-INF/container.xml to find the OPF file path
     * @param {JSZip} zip
     * @returns {Promise<string>} OPF path relative to zip root
     */
    static async readFootnote(book, { path, fragment }, { signal, assetURL } = {}) {
        if (!fragment || !Object.values(book.manifest).some(item =>
            /^(application\/xhtml\+xml|text\/html)$/i.test(item.mediaType) &&
            this.#resolveHref(item.href, book.opfPath) === path)) return null;
        const file = book.zip.file(path);
        if (!file) return null;
        const xhtml = await file.async("xml");
        checkEpubAbort(signal);
        const doc = this.#parseXhtml(xhtml);
        book.zip.checkDocument(doc);
        const note = doc.getElementById(fragment);
        if (!note) return null;
        if (note.querySelectorAll("img").length > book.limits.maxImages) throw epubLimit("too many footnote images");
        const images = await this.#buildImageRegistry(book.zip, book.manifest, book.opfPath, path, note, null, assetURL, signal);
        return this.#extractInlineHtml(note, images);
    }

    static async #parseContainer(zip) {
        const containerFile = zip.file("META-INF/container.xml");
        if (!containerFile) throw new Error("Invalid EPUB: missing META-INF/container.xml");

        const xml = await containerFile.async("xml");
        const doc = new DOMParser().parseFromString(xml, "application/xml");
        zip.checkDocument(doc);
        // Use getElementsByTagNameNS to handle default namespace
        if (doc.documentElement?.localName !== "container" || doc.getElementsByTagName("parsererror").length) {
            throw new Error("Invalid EPUB: malformed container.xml");
        }
        const rootfile = doc.getElementsByTagNameNS("*", "rootfile")[0];
        if (!rootfile) throw new Error("Invalid EPUB: no rootfile in container.xml");

        const path = resolveEpubHref(rootfile.getAttribute("full-path"), "")?.path;
        if (!path) throw new Error("Invalid EPUB: invalid OPF URI");
        return path;
    }

    /**
     * Parse the OPF file for metadata, manifest, and spine
     * @param {JSZip} zip
     * @param {string} opfPath
     * @returns {Promise<{metadata: Object, manifest: Object, spine: Array}>}
     */
    static async #parseOpf(zip, opfPath) {
        const opfFile = zip.file(opfPath);
        if (!opfFile) throw new Error(`Invalid EPUB: OPF file not found at ${opfPath}`);

        const xml = await opfFile.async("xml");
        const doc = new DOMParser().parseFromString(xml, "application/xml");
        zip.checkDocument(doc);

        if (doc.documentElement?.localName !== "package" || !doc.getElementsByTagNameNS("*", "spine").length ||
            doc.getElementsByTagName("parsererror").length) throw new Error("Invalid EPUB: malformed OPF package or missing spine");

        // --- Metadata ---
        // Use getElementsByTagNameNS with the DC namespace first, then fall back to
        // prefixed tag names for environments (e.g. linkedom) that don't handle
        // wildcard namespaces in getElementsByTagNameNS.
        const DC_NS = "http://purl.org/dc/elements/1.1/";
        const OPF_NS = "http://www.idpf.org/2007/opf";
        const metadata = {};
        const getDcElements = (tag) => {
            const byNs = doc.getElementsByTagNameNS(DC_NS, tag);
            if (byNs.length > 0) return Array.from(byNs);
            const byName = doc.getElementsByTagName(`dc:${tag}`);
            if (byName.length > 0) return Array.from(byName);
            return [];
        };
        const getDcText = (tag, preferRole) => {
            const els = getDcElements(tag);
            if (preferRole) {
                for (const el of els) {
                    const role = el.getAttributeNS(OPF_NS, "role");
                    if (role === preferRole) return el.textContent?.trim() || "";
                }
            }
            return els[0]?.textContent?.trim() || "";
        };
        const getDcAll = (tag) => getDcElements(tag)
            .map((el) => el.textContent?.trim())
            .filter(Boolean);

        metadata.title = getDcText("title");
        metadata.author = getDcText("creator", "aut") || getDcText("creator");
        metadata.publisher = getDcText("publisher");
        metadata.date = getDcText("date");
        metadata.language = getDcText("language");
        metadata.description = getDcText("description");
        metadata.subjects = getDcAll("subject");
        metadata.identifier = getDcText("identifier");

        // --- Manifest ---
        // Use getElementsByTagNameNS("*", ...) to handle namespaced OPF (default xmlns)
        const manifest = Object.create(null);
        const manifestEl = doc.getElementsByTagNameNS("*", "manifest")[0];
        const manifestItems = manifestEl ? manifestEl.getElementsByTagNameNS("*", "item") : doc.getElementsByTagNameNS("*", "item");
        for (const item of manifestItems) {
            const id = item.getAttribute("id");
            const href = item.getAttribute("href");
            const mediaType = item.getAttribute("media-type");
            const properties = item.getAttribute("properties");
            const fallback = item.getAttribute("fallback");
            if (id && href) {
                manifest[id] = { href, mediaType, properties, fallback };
            }
        }

        // EPUB2 cover image reference (<meta name="cover" content="cover-id"/>)
        const metaEls = doc.getElementsByTagNameNS("*", "meta");
        for (const metaEl of metaEls) {
            if (metaEl.getAttribute("name") === "cover") {
                const coverId = metaEl.getAttribute("content");
                const coverItem = manifest[coverId];
                if (coverItem) {
                    metadata.coverHref = this.#resolveHref(coverItem.href, opfPath);
                }
                break;
            }
        }

        // EPUB3 cover image: <item properties="cover-image" .../>
        if (!metadata.coverHref) {
            for (const item of Object.values(manifest)) {
                if (item.properties && item.properties.split(/\s+/).includes("cover-image")) {
                    metadata.coverHref = this.#resolveHref(item.href, opfPath);
                    break;
                }
            }
        }

        // --- Spine ---
        const spine = [];
        const spineEl = doc.getElementsByTagNameNS("*", "spine")[0];
        const spineItems = spineEl ? spineEl.getElementsByTagNameNS("*", "itemref") : doc.getElementsByTagNameNS("*", "itemref");
        for (const itemref of spineItems) {
            const idref = itemref.getAttribute("idref");
            if (idref && manifest[idref]) {
                // A manifest resource can appear more than once. Each itemref
                // owns its own occurrence, even when both resolve to one path.
                spine.push({ ...manifest[idref] });
            }
        }

        return { metadata, manifest, spine, ncxId: spineEl?.getAttribute("toc") };
    }

    // ──────────────────────────────────────────────
    //  TOC parsing (EPUB3 nav + EPUB2 NCX)
    // ──────────────────────────────────────────────

    /**
     * Parse TOC from EPUB3 nav or EPUB2 NCX
     * @param {JSZip} zip
     * @param {Object} manifest
     * @param {string} opfPath
     * @returns {Promise<Array<{label: string, href: string}>>}
     */
    static async #parseToc(zip, manifest, opfPath, ncxId) {
        const items = Object.values(manifest);
        const declaredNav = items.filter(item => item.properties?.split(/\s+/).includes("nav"));
        const ncx = new Set([manifest[ncxId], ...items.filter(item => item.mediaType === "application/x-dtbncx+xml")].filter(Boolean));
        // Some older publishers omitted properties="nav". Only try a conventional
        // filename after the declared sources, never arbitrary chapter substrings.
        const legacyNav = items.filter(item => !declaredNav.includes(item) &&
            /(?:^|\/)(?:nav|toc)\.x?html?$/i.test(item.href) && item.mediaType === "application/xhtml+xml");
        for (const [entries, parser] of [[declaredNav, this.#parseNavToc], [ncx, this.#parseNcxToc], [legacyNav, this.#parseNavToc]]) {
            for (const item of entries) {
                try {
                    const toc = await parser.call(this, zip, item.href, opfPath);
                    if (toc.length) return toc;
                } catch (error) {
                    rethrowEpubControlError(error);
                    this.#logger.log("Ignoring unusable EPUB navigation candidate:", item.href, error);
                }
            }
        }
        return [];
    }

    /**
     * Parse EPUB3 nav.xhtml TOC
     */
    static async #parseNavToc(zip, navHref, opfPath) {
        const navPath = this.#resolveHref(navHref, opfPath);
        const navFile = zip.file(navPath);
        if (!navFile) return [];

        const html = await navFile.async("xml");
        const doc = new DOMParser().parseFromString(html, "application/xhtml+xml");
        zip.checkDocument(doc);

        // Find <nav epub:type="toc">. Namespace-aware CSS selectors are not
        // reliable in all DOM implementations (e.g. linkedom), so scan navs.
        let navEl;
        for (const nav of doc.querySelectorAll("nav")) {
            const type = nav.getAttribute("epub:type") || nav.getAttribute("type");
            if (type?.split(/\s+/).includes("toc")) {
                navEl = nav;
                break;
            }
        }
        if (!navEl) {
            navEl = Array.from(doc.querySelectorAll("nav")).find(nav => !nav.getAttribute("epub:type") && !nav.getAttribute("type"));
        }
        if (!navEl) return [];

        const entries = [];
        // Compute nesting depth by walking up the DOM tree counting
        // ancestor <ol>/<ul> elements inside the nav.
        const links = navEl.querySelectorAll("a, span");
        for (const link of links) {
            const href = link.getAttribute("href");
            const label = link.textContent?.trim();
            if (href && label) {
                const resolved = resolveEpubHref(href, navPath);
                if (resolved) {
                    let olDepth = 0;
                    let parent = link.parentElement;
                    while (parent && parent !== navEl) {
                        const tag = parent.tagName?.toLowerCase();
                        if (tag === "ol" || tag === "ul") olDepth++;
                        parent = parent.parentElement;
                    }
                    // The outermost <ol>/<ul> is the list container, not a
                    // nesting level — subtract 1 so top-level entries are 0.
                    const level = Math.max(0, olDepth - 1);
                    entries.push({ label, href: resolved.key, path: resolved.path, fragment: resolved.fragment, level });
                }
            }
        }

        return entries;
    }

    /**
     * Parse EPUB2 toc.ncx TOC
     */
    static async #parseNcxToc(zip, ncxHref, opfPath) {
        const ncxPath = this.#resolveHref(ncxHref, opfPath);
        const ncxFile = zip.file(ncxPath);
        if (!ncxFile) return [];

        const xml = await ncxFile.async("xml");
        const doc = new DOMParser().parseFromString(xml, "application/xml");
        zip.checkDocument(doc);

        // Use getElementsByTagNameNS to handle default namespace (xmlns="http://www.daisy.org/z3986/2005/ncx/")
        const entries = [];
        const navPoints = doc.getElementsByTagNameNS("*", "navPoint");
        for (const point of navPoints) {
            const labelEl = point.getElementsByTagNameNS("*", "navLabel")[0]?.getElementsByTagNameNS("*", "text")[0];
            const contentEl = point.getElementsByTagNameNS("*", "content")[0];
            if (labelEl && contentEl) {
                const label = labelEl.textContent?.trim();
                const src = contentEl.getAttribute("src");
                if (label && src) {
                    const resolved = resolveEpubHref(src, ncxPath);
                    if (resolved) {
                        // Compute nesting depth by counting ancestor navPoint elements
                        let level = 0;
                        let parent = point.parentElement;
                        while (parent) {
                            if (parent.tagName?.toLowerCase() === "navpoint") level++;
                            parent = parent.parentElement;
                        }
                        entries.push({ label, href: resolved.key, path: resolved.path, fragment: resolved.fragment, level });
                    }
                }
            }
        }

        return entries;
    }

    // ──────────────────────────────────────────────
    //  Spine processing
    // ──────────────────────────────────────────────

    /**
     * Scan an XHTML file for <img> elements and extract referenced images
     * from the zip as data: URLs. Returns a map of raw src → data URL.
     * External (http/https) and already-inline images are skipped.
     * @param {JSZip} zip
     * @param {Object} manifest - EPUB manifest
     * @param {string} filePath - Zip-absolute path of the XHTML spine file
     * @param {string} xhtml - The XHTML source
     * @returns {Promise<Object<string,string>>}
     */
    static async #buildImageRegistry(zip, manifest, opfPath, filePath, doc, globalCache, assetURL, signal) {
        const registry = Object.create(null);
        try {
            const imgs = doc.querySelectorAll("img");
            for (const img of imgs) {
                const src = img.getAttribute("src");
                if (!src) continue;
                // Already inline or external: leave external images out
                // entirely (privacy / anti-tracking) and skip data:/blob:.
                if (/^(data:|blob:)/i.test(src)) continue;
                if (/^(https?:|\/\/)/i.test(src)) continue;
                let abs = this.#resolveHref(src, filePath);
                if (!abs || registry[src]) continue;
                // Cross-spine cache: avoid re-encoding the same image
                // (base64 is expensive and bloats storage when duplicated).
                if (globalCache && globalCache[abs]) {
                    registry[src] = globalCache[abs];
                    continue;
                }
                let file = zip.file(abs);
                // Fallback: some EPUBs (notably cover pages) reference images
                // relative to the OPF file rather than the XHTML file. If the
                // XHTML-relative path doesn't exist, try the OPF-relative path.
                if (!file && opfPath) {
                    const opfAbs = this.#resolveHref(src, opfPath);
                    if (opfAbs && opfAbs !== abs) {
                        file = zip.file(opfAbs);
                        if (file) abs = opfAbs;
                    }
                }
                if (!file) continue;
                // Prefer the media-type declared in the OPF manifest
                // (handles extension-less images); fall back to extension.
                let mime = this.#lookupManifestMediaType(manifest, opfPath, abs);
                if (!mime) mime = this.#guessImageMime(abs);
                if (!mime || !mime.startsWith("image/")) continue;
                try {
                    const dataUrl = assetURL ? await assetURL(abs, file, mime, signal) : `data:${mime};base64,${await file.async("base64")}`;
                    registry[src] = dataUrl;
                    if (globalCache) globalCache[abs] = dataUrl;
                } catch (e) {
                    rethrowEpubControlError(e);
                    this.#logger.warn(`[epub] Failed to extract image: ${abs}`);
                }
            }
        } catch (e) {
            rethrowEpubControlError(e);
            this.#logger.warn("[epub] buildImageRegistry failed:", e.message);
        }
        return registry;
    }

    /**
     * Serialize an inline <svg> element into a safe data: URL.
     * Rendered via <img src="data:image/svg+xml;base64,...">, which
     * browsers force-sandbox (no script execution, no external loads).
     * @param {Element} svgNode
     * @param {number} [maxBytes=500000]
     * @returns {string|null}
     */
    static #serializeSvgToDataUrl(svgNode, maxBytes = 500000) {
        try {
            if (!svgNode.getAttribute("xmlns")) {
                svgNode.setAttribute("xmlns", "http://www.w3.org/2000/svg");
            }
            let svgString = serializeEpubSvg(svgNode);
            svgString = svgString.replace(/^<\?xml[^>]*\?>\s*/, "");
            const bytes = new TextEncoder().encode(svgString);
            if (bytes.length > maxBytes) return null;
            let binary = "";
            for (let i = 0; i < bytes.length; i += 0x8000) {
                binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
            }
            return `data:image/svg+xml;base64,${btoa(binary)}`;
        } catch (e) {
            return null;
        }
    }

    /** Preserve order and grouping without passing through the author's layout CSS. */
    static #extractImageBlock(node, imageRegistry) {
        const tag = node.tagName.toLowerCase();
        if (tag === "img") return this.#renderInlineImage(node, imageRegistry);
        if (tag === "svg") return this.#renderSvgImage(node);
        if (tag !== "figure") return "";

        const children = (parent) => {
            let html = "";
            for (const child of parent.childNodes) {
                if (child.nodeType === Node.TEXT_NODE) {
                    html += this.#escapeHtml(child.textContent);
                    continue;
                }
                if (child.nodeType !== Node.ELEMENT_NODE) continue;
                const childTag = child.tagName.toLowerCase();
                if (["script", "style", "noscript"].includes(childTag)) continue;
                if (["figure", "svg", "img"].includes(childTag)) {
                    html += this.#extractImageBlock(child, imageRegistry);
                } else if (childTag === "figcaption" || childTag === "p") {
                    html += `<${childTag}>${this.#extractInlineHtml(child, imageRegistry)}</${childTag}>`;
                } else if (child.querySelector("figure, figcaption, p")) {
                    // Flatten wrappers but retain ordered figure content below them.
                    html += children(child);
                } else {
                    html += this.#extractInlineElement(child, imageRegistry);
                }
            }
            return html;
        };
        const content = children(node).trim();
        return content ? `<figure>${content}</figure>` : "";
    }

    static #imageDimensionsAttribute(node) {
        const dimensions = getEpubImageDimensions(node);
        return dimensions.length ? ` style="${dimensions.join(";")}"` : "";
    }

    static #renderSvgImage(node) {
        const dataUrl = this.#serializeSvgToDataUrl(node);
        if (!dataUrl) return '<span class="epub-image-missing">[SVG 图形过大]</span>';
        const alt = node.getAttribute("aria-label") ?? node.querySelector(":scope > title")?.textContent ?? "SVG graphic";
        return `<img src="${dataUrl}" alt="${this.#escapeHtml(alt)}"${this.#imageDimensionsAttribute(node)}>`;
    }

    /** True only if the paragraph contains images but no text outside them. */
    static #isImageParagraph(node) {
        const children = (parent) => {
            for (const child of parent.childNodes) {
                if (child.nodeType === Node.TEXT_NODE && child.textContent.trim()) return false;
                if (child.nodeType !== Node.ELEMENT_NODE) continue;
                const tag = child.tagName.toLowerCase();
                if (["img", "svg", "script", "style", "noscript"].includes(tag)) continue;
                if (!children(child)) return false;
            }
            return true;
        };
        return !!node.querySelector("img, svg") && children(node);
    }

    /**
     * Render a single <img> with an inlined data: URL, keeping only safe
     * attributes (src, alt, title, bounded dimensions). Returns a dashed placeholder span
     * (`<span class="epub-image-missing">`) when the image cannot be
     * inlined (missing file, unsupported format, external URL blocked).
     * @param {Element} img
     * @param {Object|null} imageRegistry
     * @returns {string}
     */
    static #renderInlineImage(img, imageRegistry) {
        const src = img.getAttribute("src");
        let dataUrl = "";
        if (src && /^data:image\//i.test(src)) {
            // Defense-in-depth: only pass through image data: URLs.
            // Non-image data: URLs (e.g. data:text/html) are dropped here;
            // the sanitize layer also enforces this, but converter-level
            // filtering protects any future path that might bypass sanitize.
            dataUrl = src;
        } else if (src && imageRegistry && imageRegistry[src]) {
            dataUrl = imageRegistry[src];
        }
        if (!dataUrl) {
            // Image could not be inlined (missing file, unsupported format,
            // external URL blocked for privacy). Render a placeholder so the
            // user knows an image was here instead of silently dropping it.
            const altText = img.getAttribute("alt") || img.getAttribute("title") || "";
            const label = altText ? `图片缺失：${altText}` : "图片缺失";
            return `<span class="epub-image-missing">[${this.#escapeHtml(label)}]</span>`;
        }
        let html = `<img src="${this.#escapeHtml(dataUrl)}"`;
        const alt = img.getAttribute("alt");
        if (alt !== null) html += ` alt="${this.#escapeHtml(alt)}"`;
        const title = img.getAttribute("title");
        if (title !== null) html += ` title="${this.#escapeHtml(title)}"`;
        html += this.#imageDimensionsAttribute(img) + ">";
        return html;
    }

    /**
     * Look up an image's media-type from the OPF manifest by matching the
     * zip-absolute path. Handles extension-less images that #guessImageMime
     * cannot classify. Returns null when no manifest match is found.
     * @param {Object} manifest - {id: {href, mediaType, ...}}
     * @param {string} absPath - Zip-absolute path of the image
     * @returns {string|null}
     */
    static #lookupManifestMediaType(manifest, opfPath, absPath) {
        if (!manifest || !absPath) return null;
        // Resolve each manifest item's href to a zip-absolute path and
        // match exactly — basename-only matching misassigns MIME types
        // when the same filename exists in different directories.
        for (const item of Object.values(manifest)) {
            if (!item || !item.href || !item.mediaType) continue;
            const resolved = this.#resolveHref(item.href, opfPath);
            if (resolved === absPath) {
                return item.mediaType;
            }
        }
        return null;
    }

    /**
     * Guess an image MIME type from a file path extension.
     * @param {string} path
     * @returns {string|null}
     */
    static #guessImageMime(path) {
        const ext = path.split(".").pop()?.toLowerCase() || "";
        const map = {
            png: "image/png",
            jpg: "image/jpeg",
            jpeg: "image/jpeg",
            gif: "image/gif",
            webp: "image/webp",
            avif: "image/avif",
            bmp: "image/bmp",
            svg: "image/svg+xml",
        };
        return map[ext] || null;
    }

    /**
     * Extract the cover image from the EPUB zip as a data URL.
     * Returns null when no cover is declared or the image cannot be read.
     * @param {JSZip} zip
     * @param {string} coverHref - Zip-absolute path of the cover image
     * @param {Object} manifest - EPUB manifest (for MIME lookup)
     * @param {string} opfPath - OPF file path (for MIME lookup)
     * @returns {Promise<string|null>}
     */
    static async #extractCoverDataUrl(zip, coverHref, manifest, opfPath) {
        if (!coverHref) return null;
        try {
            const file = zip.file(coverHref);
            if (!file) return null;
            let mime = this.#lookupManifestMediaType(manifest, opfPath, coverHref);
            if (!mime) mime = this.#guessImageMime(coverHref);
            if (!mime || !mime.startsWith("image/")) return null;
            const b64 = await file.async("base64");
            return `data:${mime};base64,${b64}`;
        } catch (e) {
            rethrowEpubControlError(e);
            this.#logger.warn(`[epub] Failed to extract cover image: ${coverHref}`);
            return null;
        }
    }

    /**
     * Resolve a spine manifest item to a processable HTML/XML item using OPF fallback chain.
     * @param {Object} item - Spine manifest item
     * @param {Object} manifest - Full manifest
     * @param {number} depth - Recursion guard
     * @returns {Object|null} Processable item or null
     */
    static #resolveSpineItem(item, manifest, depth = 0) {
        if (!item) return null;
        if (depth > 10) return null; // Prevent circular fallback loops
        const mediaType = item.mediaType || "";
        if (mediaType.includes("html") || mediaType.includes("xml")) {
            return item;
        }
        if (item.fallback && manifest[item.fallback]) {
            return this.#resolveSpineItem(manifest[item.fallback], manifest, depth + 1);
        }
        return null;
    }


    /**
     * Process all spine items in order, producing htmlLines and titles.
     * Also builds a filePath → startLine mapping for NCX/TOC cross-referencing.
     * @param {JSZip} zip
     * @param {Array} spine
     * @param {Object} manifest
     * @param {string} opfPath
     * @returns {Promise<{htmlLines: Array, titles: Array, spineBreaks: Array, fileToLine: Object, fragmentToLine: Object, footnoteMap: Object}>}
     */

    static async #processSpine(zip, spine, manifest, opfPath, onItemProgress, limits, signal, assetURL) {
        const htmlLines = [];
        const titles = [];
        // Cross-spine image cache: absPath → data URL. Prevents repeated
        // base64 encoding of the same image referenced by multiple chapters.
        const globalImageCache = Object.create(null);
        const spineBreaks = [0]; // First page always starts at 0
        const spineRanges = [];
        const fileToLine = Object.create(null);   // {filePath: startLineNumber}
        const fragmentToLine = Object.create(null); // {filePath#id: lineNumber}
        const footnoteMap = Object.create(null);   // {footnoteId: htmlContent}
        const missingFiles = [];
        let lineNumber = 0;
        let imageCount = 0;
        this.#logger.log(`Processing ${spine.length} spine items...`);
        for (const [idx, item] of spine.entries()) {
            const filePath = this.#resolveHref(item.href, opfPath);
            let file = zip.file(filePath);

            if (!file) {
                missingFiles.push(filePath);
                this.#logger.warn(`Spine [${idx}] NOT FOUND: ${filePath} (skipping)`);
                continue;
            }

            // Resolve fallback chain for non-HTML/XML spine items
            const effectiveItem = this.#resolveSpineItem(item, manifest);
            if (!effectiveItem) {
                this.#logger.log(`Spine [${idx}] SKIP: ${filePath} (${item.mediaType}, no HTML/XML fallback)`);
                continue;
            }

            const effectivePath = effectiveItem === item ? filePath : this.#resolveHref(effectiveItem.href, opfPath);
            if (effectiveItem !== item) {
                file = zip.file(effectivePath);
                if (!file) {
                    missingFiles.push(effectivePath);
                    this.#logger.warn(`Spine [${idx}] NOT FOUND (fallback): ${effectivePath} (skipping)`);
                    continue;
                }
                this.#logger.log(`Spine [${idx}] FALLBACK: ${filePath} → ${effectivePath}`);
            }

            // Record spine boundary (skip index 0 since spineBreaks already starts with 0)
            if (lineNumber > 0) {
                spineBreaks.push(lineNumber);
            }

            // Map the normalized file path to its starting line number for NCX matching
            fileToLine[effectivePath] = lineNumber;

            checkEpubAbort(signal);
            const xhtml = await file.async("xml", undefined, signal);
            checkEpubAbort(signal);
            const doc = this.#parseXhtml(xhtml);
            checkEpubDocument(doc, limits, signal);
            // Image count budget covers every rendered image element
            // (registry-inlined, inline data: URLs, and SVG blocks alike).
            imageCount += doc.querySelectorAll("img, svg").length;
            if (imageCount > limits.maxImages) throw epubLimit("too many images");
            const t1 = performance.now();
            // Pre-resolve image resources referenced by this spine file so the
            // (synchronous) HTML walker can inline them as data: URLs.
            // globalImageCache is shared across spine items so the same image
            // referenced by multiple chapters is base64-encoded only once.
            const imageRegistry = await this.#buildImageRegistry(zip, manifest, opfPath, effectivePath, doc, globalImageCache, assetURL, signal);
            const chapterFragments = Object.create(null);
            const result = this.#processXhtml(doc, lineNumber, effectivePath, chapterFragments, imageRegistry, footnoteMap);
            Object.assign(fragmentToLine, chapterFragments);
            const elapsed = (performance.now() - t1).toFixed(1);

            if (htmlLines.length + result.elements.length > limits.maxLines) throw epubLimit("too many content lines");
            const start = lineNumber;
            const fragments = new Map();
            for (const [key, line] of Object.entries(chapterFragments)) {
                if (key.startsWith(`${effectivePath}#`)) fragments.set(line, key.slice(effectivePath.length + 1));
            }
            for (const [block, element] of result.elements.entries()) {
                element.spinePath = effectivePath;
                element.sourcePosition = { version: 1, kind: "epub", path: effectivePath,
                    occurrence: item.occurrence ?? 0, block, fragment: fragments.get(lineNumber + block),
                    signature: sourceSignature(String(element.content || "").replace(/<[^>]*>/g, "")) };
                htmlLines.push(element);
            }
            for (const title of result.titles) titles.push(title);
            lineNumber += result.elements.length;
            spineRanges.push({ path: effectivePath, start, end: lineNumber });

            if (result.elements.length > 0 || result.titles.length > 0) {
                this.#logger.log(`Spine [${idx}] ${effectivePath}: ${result.elements.length} els, ${result.titles.length} titles (${elapsed}ms)`);
            }
            if (typeof onItemProgress === "function") {
                try {
                    onItemProgress(idx + 1, spine.length);
                } catch (e) {
                    this.#logger.log("EPUB item progress callback error:", e);
                }
            }
            // Yield to the event loop between spine items so the progress UI can
            // repaint and the tab stays responsive during long conversions.
            await new Promise(resolve => setTimeout(resolve, 0));
            checkEpubAbort(signal);
        }

        // Non-fatal: surface missing files as a warning but keep the successfully
        // parsed content. Throwing here would discard the entire book just because
        // one non-critical spine item (e.g. a missing copyright page) is absent.
        if (missingFiles.length > 0) {
            this.#logger.warn(`EPUB missing spine file(s): ${missingFiles.join(", ")}`);
        }

        return { htmlLines, titles, spineBreaks, spineRanges, fileToLine, fragmentToLine, footnoteMap, missingFiles, imageCount };
    }

    /**
     * Parse a spine document once for resource discovery and block processing.
     * @param {string} xhtml - The XHTML content
     * @returns {Document|DocumentFragment}
     */
    static #parseXhtml(xhtml) {
        try {
            const xml = new DOMParser().parseFromString(xhtml, "application/xhtml+xml");
            if (!xml.querySelector("parsererror")) return xml;
        } catch {
            // Publisher documents are sometimes HTML rather than well-formed XHTML.
        }
        // The Node adapter has no browsing context or network-capable DOM.
        if (typeof document === "undefined") return new DOMParser().parseFromString(xhtml, "text/html");
        // Browser HTML parsing stays in the inert template contents document,
        // including while normalizing the fragment into a synthetic body.
        const template = document.createElement("template");
        template.innerHTML = xhtml;
        const body = template.content.ownerDocument.createElement("body");
        for (const child of [...template.content.childNodes]) {
            if (["base", "link", "meta", "title"].includes(child.localName)) child.remove();
            else body.appendChild(child);
        }
        template.content.appendChild(body);
        return template.content;
    }

    static #processXhtml(doc, lineOffset, filePath, fragmentToLine, imageRegistry = null, footnoteMap = null) {
        const elements = [];
        const titles = [];

        // Get the body content
        const body = doc.querySelector("body");
        if (!body) return { elements: [], titles: [] };

        // Process child nodes of body
        const walker = this.#createBlockWalker(body);

        for (const node of walker) {
            const tag = node.tagName?.toLowerCase();
            const textContent = node.textContent?.trim();
            const epubType = node.getAttribute("epub:type") || node.getAttribute("type") || "";
            if (/\b(footnote|endnote)\b/.test(epubType) && footnoteMap && node.id) {
                footnoteMap[`${filePath}#${node.id}`] = this.#extractInlineHtml(node, imageRegistry);
                continue;
            }
            // Register all nested anchors at their rendered block's final line.
            if (!["script", "style"].includes(tag) && fragmentToLine && filePath) {
                const line = lineOffset + elements.length;
                if (node.id) fragmentToLine[`${filePath}#${node.id}`] = line;
                for (const anchor of node.querySelectorAll("[id]")) {
                    fragmentToLine[`${filePath}#${anchor.id}`] = line;
                }
                // Flattened section/div wrappers retain their anchor at the
                // first rendered descendant, rather than losing it entirely.
                for (let parent = node.parentElement; parent && parent !== body; parent = parent.parentElement) {
                    const key = `${filePath}#${parent.id}`;
                    if (parent.id && fragmentToLine[key] === undefined) fragmentToLine[key] = line;
                }
            }

            // Standalone illustrations occupy their own reader blocks.
            if (["img", "figure", "svg"].includes(tag)) {
                const lineNumber = lineOffset + elements.length;
                const content = this.#extractImageBlock(node, imageRegistry);
                if (content) {
                    elements.push({
                        type: "image",
                        tag,
                        content,
                        // Image block consumes page space roughly equal to a
                        // full text line. Storing the equivalent charCount here
                        // keeps the data model self-consistent (pagination no
                        // longer needs an elementType-specific override).
                        charCount: Math.max(1, Math.round(CONST_PAGINATION.MAX_CHARS / CONST_PAGINATION.MAX_LINES)),
                        lineNumber,
                        elementType: "img",
                        source: "epub",
                    });
                    if (fragmentToLine && filePath && node.id) {
                        fragmentToLine[`${filePath}#${node.id}`] = lineNumber;
                    }
                }
                continue;
            }

            // Skip empty elements, but keep containers that hold images
            // (e.g. <p><img/></p> has no textContent but must render).
            if (!textContent && tag !== "br" && tag !== "hr" && !node.querySelector("img, svg")) continue;

            // Skip non-content elements
            if (["script", "style"].includes(tag)) continue;

            const lineNumber = lineOffset + elements.length;

            // Some classic EPUBs store every chapter heading in a plain paragraph.
            const chapterParagraph = tag === "p" && isNumberedChineseHeading(textContent) &&
                !node.querySelector("a, img, svg, br");
            if (chapterParagraph || /^h[1-6]$/.test(tag)) {
                const content = this.#extractInlineHtml(node, imageRegistry);
                const level = chapterParagraph ? 1 : Number(tag[1]);

                if (level === 1 && !chapterParagraph) {
                    // h1 → title page style
                    elements.push({
                        type: "title",
                        tag: "h1",
                        content: `<h1>${content}</h1>`,
                        charCount: textContent.length,
                        lineNumber,
                        elementType: "t",
                        source: "epub",
                    });
                    titles.push([textContent, lineNumber, textContent, false, 0]);
                } else {
                    // h2-h6 and inferred chapter paragraphs → heading
                    elements.push({
                        type: "heading",
                        tag: "h2",
                        content,
                        charCount: textContent.length,
                        lineNumber,
                        elementType: "h",
                        source: "epub",
                    });
                    titles.push([textContent, lineNumber, textContent, false, level - 1]);
                }
                if (fragmentToLine && filePath && node.id) {
                    fragmentToLine[`${filePath}#${node.id}`] = lineNumber;
                }
                continue;
            }

            // Tables
            if (tag === "table") {
                const content = this.#extractTableHtml(node, imageRegistry);
                if (content.trim()) {
                    elements.push({
                        type: "table",
                        tag: "table",
                        content,
                        charCount: textContent.length,
                        lineNumber,
                        elementType: "b",
                        source: "epub",
                    });
                    if (fragmentToLine && filePath && node.id) {
                        fragmentToLine[`${filePath}#${node.id}`] = lineNumber;
                    }
                }
                continue;
            }

            // Lists
            if (tag === "ul" || tag === "ol") {
                const content = this.#extractListHtml(node, imageRegistry);
                if (content.trim()) {
                    elements.push({
                        type: "list",
                        tag,
                        content,
                        charCount: textContent.length,
                        lineNumber,
                        elementType: "l",
                        source: "epub",
                    });
                    if (fragmentToLine && filePath && node.id) {
                        fragmentToLine[`${filePath}#${node.id}`] = lineNumber;
                    }
                }
                continue;
            }

            // Blockquotes
            if (tag === "blockquote") {
                const content = this.#extractInlineHtml(node, imageRegistry);
                if (content.trim()) {
                    elements.push({
                        type: "quote",
                        tag: "blockquote",
                        content,
                        charCount: textContent.length,
                        lineNumber,
                        elementType: "q",
                        source: "epub",
                    });
                    if (fragmentToLine && filePath && node.id) {
                        fragmentToLine[`${filePath}#${node.id}`] = lineNumber;
                    }
                }
                continue;
            }

            // Paragraphs and divs
            if (["p", "div", "li", "td", "th", "dt", "dd"].includes(tag)) {
                // Plain-text EPUB conversions can leave a chapter heading at the
                // end of the previous paragraph, after a source newline.
                const newline = tag === "p" && node.children.length === 0 ? textContent.lastIndexOf("\n") : -1;
                const beforeHeading = newline > 0 ? textContent.slice(0, newline).trimEnd() : "";
                const trailingHeading = newline > 0 ? textContent.slice(newline + 1).trim() : "";
                const splitHeading = /[。！？]$/.test(beforeHeading) && isNumberedChineseHeading(trailingHeading);
                const content = splitHeading ? this.#escapeHtml(beforeHeading) : this.#extractInlineHtml(node, imageRegistry);
                if (content.trim()) {
                    // Keep the existing paragraph record/locator and pagination
                    // weight; only use illustration layout for image-only prose.
                    const illustration = tag === "p" && this.#isImageParagraph(node);
                    elements.push({
                        type: "paragraph",
                        tag: "p",
                        content,
                        charCount: splitHeading ? beforeHeading.length : textContent.length,
                        ...(illustration ? { className: "epub-image-block" } : {}),
                        ...(this.#legacyRunElements.get(node)?.length && {
                            legacySignatures: [...new Set(this.#legacyRunElements.get(node).map(el =>
                                sourceSignature(this.#extractInlineHtml(el, imageRegistry).replace(/<[^>]*>/g, ""))))],
                        }),
                        lineNumber,
                        elementType: "p",
                        source: "epub",
                    });
                    if (fragmentToLine && filePath && node.id) {
                        fragmentToLine[`${filePath}#${node.id}`] = lineNumber;
                    }
                }
                if (splitHeading) {
                    const headingLine = lineOffset + elements.length;
                    elements.push({
                        type: "heading",
                        tag: "h2",
                        content: this.#escapeHtml(trailingHeading),
                        charCount: trailingHeading.length,
                        lineNumber: headingLine,
                        elementType: "h",
                        source: "epub",
                    });
                    titles.push([trailingHeading, headingLine, trailingHeading, false, 0]);
                }
                continue;
            }

            // Preformatted blocks
            if (tag === "pre") {
                const content = node.textContent || "";
                elements.push({
                    type: "preformatted",
                    tag: "pre",
                    content,
                    charCount: content.length,
                    lineNumber,
                    elementType: "c",
                    source: "epub",
                });
                if (fragmentToLine && filePath && node.id) {
                    fragmentToLine[`${filePath}#${node.id}`] = lineNumber;
                }
                continue;
            }

            // Line breaks / horizontal rules
            if (tag === "br" || tag === "hr") {
                elements.push({
                    type: "empty",
                    tag: "span",
                    content: "",
                    charCount: 0,
                    lineNumber,
                    elementType: "e",
                    source: "epub",
                });
                continue;
            }

            // Default: treat as paragraph
            if (textContent.trim()) {
                const content = this.#extractInlineHtml(node, imageRegistry);
                elements.push({
                    type: "paragraph",
                    tag: "p",
                    content,
                    charCount: textContent.length,
                    lineNumber,
                    elementType: "p",
                    source: "epub",
                });
                if (fragmentToLine && filePath && node.id) {
                    fragmentToLine[`${filePath}#${node.id}`] = lineNumber;
                }
            }
        }

        // Inline images inside paragraphs don't contribute to textContent,
        // so pagination would under-count their visual space. Add an
        // equivalent char count per inline image (≈ one line of text).
        // Regex scanning is safe here: text content was HTML-escaped by
        // #extractInlineHtml (< → &lt;), so literal '<img' only comes from
        // actual inlined image tags, never from user text.
        const inlineImgWeight = Math.max(1, Math.round(CONST_PAGINATION.MAX_CHARS / CONST_PAGINATION.MAX_LINES));
        for (const el of elements) {
            if (el.type === "paragraph" && el.content && (el.content.includes("<img") || el.content.includes("epub-image-missing"))) {
                const imgCount = (el.content.match(/<img\s[^>]*>/g) || []).length;
                // Match only actual <span class="...epub-image-missing..."> elements,
                // not the literal string "epub-image-missing" appearing in body text.
                const placeholderCount = (el.content.match(/<span[^>]*class="[^"]*epub-image-missing[^"]*"[^>]*>/g) || []).length;
                el.charCount += (imgCount + placeholderCount) * inlineImgWeight;
            }
        }

        return { elements, titles };
    }

    static #legacyRunElements = new WeakMap();

    /**
     * Create a flat list of block-level elements from a container
     * Skips nested block elements to avoid double-counting
     * @param {Element} container
     * @returns {Element[]}
     */
    static #createBlockWalker(container) {
        const result = [];
        let run = [];
        const flush = () => {
            if (!run.length) return;
            if (run.some(node => node.nodeType === 1 || node.textContent?.trim())) {
                const paragraph = container.ownerDocument.createElement("p");
                container.insertBefore(paragraph, run[0]);
                for (const node of run) paragraph.appendChild(node);
                result.push(paragraph);
                // v6 omitted surrounding text, emitting each inline child separately.
                // Keep just locator signatures for those formerly bookmarkable blocks.
                this.#legacyRunElements.set(paragraph, run.filter(node => node.nodeType === 1));
            }
            run = [];
        };
        for (const child of Array.from(container.childNodes)) {
            if (child.nodeType !== 1 && child.nodeType !== 3 && child.nodeType !== 4) continue;
            if (child.nodeType !== 1 || INLINE_TAGS.has(child.localName?.toLowerCase()) ||
                ["code","abbr","cite","q","kbd","s","del","ins","time","var","samp","bdi","bdo","wbr"].includes(child.localName?.toLowerCase())) {
                // Do not fold semantic footnotes into paragraph text.
                if (child.nodeType !== 1 || !/\b(footnote|endnote)\b/.test(child.getAttribute("epub:type") || child.getAttribute("type") || "")) {
                    run.push(child);
                    continue;
                }
            }
            flush();

            const tag = child.tagName?.toLowerCase();

            // Skip non-content containers
            if (["script", "style"].includes(tag)) continue;

            const semanticType = child.getAttribute("epub:type") || child.getAttribute("type") || "";
            if (/\b(footnote|endnote)\b/.test(semanticType)) {
                result.push(child);
                continue;
            }

            // Keep lists as whole blocks (processed as a "list" line type)
            if (tag === "ul" || tag === "ol") {
                result.push(child);
                continue;
            }

            // For definition lists
            if (tag === "dl") {
                for (const item of child.children) {
                    if (item.tagName?.toLowerCase() === "dt" || item.tagName?.toLowerCase() === "dd") {
                        result.push(item);
                    }
                }
                continue;
            }

            // Keep tables as whole blocks
            if (tag === "table") {
                result.push(child);
                continue;
            }

            // For sections/articles/divs, recurse to get block children.
            // Divs are included here (not pushed whole) so that wrappers like
            // <div class="chapter"><p>...</p><ul>...</ul></div> preserve their
            // inner block structure instead of being flattened to one paragraph.
            // If recursion yields nothing (e.g. div with only inline text), fall
            // back to pushing the div itself so its content is still rendered.
            if (["section", "article", "header", "footer", "nav", "aside", "div", "picture"].includes(tag)) {
                const subItems = this.#createBlockWalker(child);
                if (subItems.length > 0) {
                    for (const item of subItems) result.push(item);
                } else {
                    result.push(child);
                }
                continue;
            }

            result.push(child);
        }

        flush();
        return result;
    }

    /**
     * Extract table HTML, preserving only table/thead/tbody/tr/th/td structure.
     * @param {Node} node
     * @returns {string} HTML string
     */
    static #extractTableHtml(node, imageRegistry = null) {
        const serializeRow = (row) => {
            let html = "<tr>";
            for (const cell of row.querySelectorAll(":scope > th, :scope > td")) {
                const cellTag = cell.tagName.toLowerCase();
                const colspan = cell.getAttribute("colspan");
                const rowspan = cell.getAttribute("rowspan");
                let attrs = "";
                if (colspan && /^\d+$/.test(colspan)) attrs += ` colspan="${colspan}"`;
                if (rowspan && /^\d+$/.test(rowspan)) attrs += ` rowspan="${rowspan}"`;
                html += `<${cellTag}${attrs}>${this.#extractInlineHtml(cell, imageRegistry)}</${cellTag}>`;
            }
            html += "</tr>";
            return html;
        };

        let html = "<table>";
        const caption = node.querySelector(":scope > caption");
        if (caption) html += `<caption>${this.#extractInlineHtml(caption, imageRegistry)}</caption>`;
        for (const section of node.querySelectorAll(":scope > thead, :scope > tbody, :scope > tfoot")) {
            const sectionTag = section.tagName.toLowerCase();
            html += `<${sectionTag}>`;
            for (const row of section.querySelectorAll(":scope > tr")) {
                html += serializeRow(row);
            }
            html += `</${sectionTag}>`;
        }
        for (const row of node.querySelectorAll(":scope > tr")) {
            html += serializeRow(row);
        }
        html += "</table>";
        return html;
    }

    /**
     * Extract list HTML, preserving only ul/ol/li structure and inline marks.
     * @param {Node} node
     * @returns {string} HTML string
     */
    static #extractListHtml(node, imageRegistry = null) {
        const tag = node.tagName?.toLowerCase();
        if (tag !== "ul" && tag !== "ol") return "";

        let html = `<${tag}>`;
        for (const li of node.querySelectorAll(":scope > li")) {
            html += "<li>";
            for (const child of li.childNodes) {
                if (child.nodeType === Node.TEXT_NODE) {
                    html += this.#escapeHtml(child.textContent);
                } else if (child.nodeType === Node.ELEMENT_NODE) {
                    const childTag = child.tagName?.toLowerCase();
                    if (childTag === "ul" || childTag === "ol") {
                        html += this.#extractListHtml(child, imageRegistry);
                    } else {
                        html += this.#extractInlineElement(child, imageRegistry);
                    }
                }
            }
            html += "</li>";
        }
        html += `</${tag}>`;
        return html;
    }

    /**
     * Extract inline HTML from a node, preserving em/strong/a/b/i/u/sub/sup marks
     * @param {Node} node
     * @returns {string} HTML string
     */
    static #extractInlineHtml(node, imageRegistry = null) {
        const tag = node.tagName?.toLowerCase();
        if (tag === "img") return this.#renderInlineImage(node, imageRegistry);
        if (tag === "svg") return this.#renderSvgImage(node);
        let html = "";
        for (const child of node.childNodes) {
            if (child.nodeType === Node.TEXT_NODE || child.nodeType === 4) html += this.#escapeHtml(child.textContent);
            else if (child.nodeType === Node.ELEMENT_NODE) html += this.#extractInlineElement(child, imageRegistry);
        }
        return html;
    }

    static #extractInlineElement(node, imageRegistry) {
        const tag = node.tagName.toLowerCase();
        if (["script", "style", "noscript"].includes(tag)) return "";
        if (tag === "br") return "<br>";
        const html = this.#extractInlineHtml(node, imageRegistry);
        return INLINE_TAGS.has(tag) ? `<${tag}${this.#getSafeAttributes(node)}>${html}</${tag}>` : html;
    }

    /**
     * Get safe HTML attributes from an element (class, href, title only).
     * Class values are filtered against a whitelist so an attacker-crafted
     * EPUB cannot inject arbitrary classes (e.g. "dropCap", "author") that
     * would hijack reader CSS.
     * @param {Element} el
     * @returns {string} Attribute string like ' class="foo" href="bar"'
     */
    static #getSafeAttributes(el) {
        const SAFE_CLASSES = new Set([
            "dropCap", "first", "noIndent", "author", "end-page", "synthetic-page", "title",
        ]);
        let attrs = "";
        const tag = el.tagName?.toLowerCase();
        const safeAttrs = ["class", "title"];
        for (const name of safeAttrs) {
            const val = el.getAttribute(name);
            if (val !== null && val !== "") {
                if (name === "class") {
                    const filtered = val.split(/\s+/).filter((c) => SAFE_CLASSES.has(c)).join(" ");
                    if (filtered) {
                        attrs += ` class="${this.#escapeHtml(filtered)}"`;
                    }
                } else {
                    attrs += ` ${name}="${this.#escapeHtml(val)}"`;
                }
            }
        }

        // href is allowed only for <a> with safe schemes
        const href = el.getAttribute("href");
        if (href !== null && tag === "a" && this.#isAllowedHref(href)) {
            attrs += ` href="${this.#escapeHtml(href)}"`;
            // EPUB noteref links: mark as footnote so the reader's footnote
            // popup system (a[rel='footnote']) can pick them up.
            const linkType = el.getAttribute("epub:type") || el.getAttribute("type") || "";
            if (/\bnoteref\b/.test(linkType)) {
                attrs += ' rel="footnote"';
            }
        }

        // id is allowed only as a fragment anchor (e.g., <a id="note">)
        const id = el.getAttribute("id");
        if (id !== null && /^[a-zA-Z][\w\-:.]*$/.test(id)) {
            attrs += ` id="${this.#escapeHtml(id)}"`;
        }

        return attrs;
    }

    /**
     * Escape HTML special characters
     * @param {string} str
     * @returns {string}
     */
    static #escapeHtml(str) {
        return str
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    /**
     * Check whether an href value is safe to preserve
     * @param {string} href
     * @returns {boolean}
     */
    static #isAllowedHref(href) {
        if (!href) return false;
        // Strip ASCII control chars and whitespace (0x00-0x20, 0x7f) before
        // scheme check: browsers strip these when navigating, so a value like
        // `java\nscript:alert(1)` would still execute as `javascript:`.
        const lower = href.replace(/[\u0000-\u0020\u007f]+/g, "").toLowerCase();
        // Reject dangerous URL schemes
        const dangerousSchemes = ["javascript:", "data:", "vbscript:", "file:", "about:"];
        for (const scheme of dangerousSchemes) {
            if (lower.startsWith(scheme)) return false;
        }
        // Reject protocol-relative URLs (e.g. //evil.com) which would navigate
        // the reader tab to an external site on click.
        if (lower.startsWith("//")) return false;
        return true;
    }

    /**
     * Resolve a relative href against a base path within the EPUB
     * @param {string} href - Relative or absolute href
     * @param {string} basePath - The path of the referencing file
     * @returns {string} Resolved path relative to zip root
     */
    static #resolveHref(href, basePath) {
        return resolveEpubHref(href, basePath)?.path || "";
    }
}
