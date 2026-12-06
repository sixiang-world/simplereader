import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolveObjectURL } from "node:buffer";
import { DOMParser, Node, parseHTML } from "linkedom";
import { resolveEpubHref } from "../shared/core/file/epub-path.js";
import { prepareOriginalDocument } from "../client/src/modules/epub/original-document.js";

const htmlDocument = () => parseHTML("<!doctype html><html><head></head><body></body></html>").document;
globalThis.document = htmlDocument();
globalThis.document.implementation ??= { createHTMLDocument: htmlDocument };
globalThis.DOMParser = DOMParser;
globalThis.Node = Node;
globalThis.XMLSerializer ??= class { serializeToString(node) { return String(node); } };

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const font = await readFile(new URL("../client/fonts/KingHwa_OldSong/0179f5045a40e0445f7b86b86ed66d99.woff2", import.meta.url));
const bookFiles = new Map([
    ["OPS/css/base.css", new Blob([`
        @font-face { font-family: PackageFace; src: url("../font/book.woff2") format("woff2"); }
        .reading { -epub-writing-mode: vertical-rl; font-family: PackageFace; }
        .art { width: 90%; }
        .online-illustration { background-image: url("https://example.invalid/online-image.png"); }
    `], { type: "text/css" })],
    ["OPS/font/book.woff2", new Blob([font], { type: "font/woff2" })],
    ["OPS/art/local.png", new Blob([png], { type: "image/png" })],
    ["OPS/script/info.js", new Blob(["/* Optional reader extension. */"], { type: "application/javascript" })],
]);
const source = `<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja">
<head>
  <title>作者版式</title>
  <meta name="viewport" content="width=640px,height=800px" />
  <meta name="viewport" content="width=1000,height=600" />
  <link rel="stylesheet" href="../css/base.css" />
  <link rel="stylesheet" href="https://example.invalid/hosted.css" />
  <script src="../script/info.js"></script>
</head>
<body class="reading">
  <p><ruby>山<rt>やま</rt></ruby></p>
  <figure><img class="art" src="../art/local.png" alt="原图" /><figcaption>原图图注</figcaption></figure>
  <img src="https://example.invalid/online-image.png" alt="在线插图" />
  <img src="file:///book-samples/reference.png" alt="文件插图" />
</body>
</html>`;
const reads = [];
const created = [];
const createURL = URL.createObjectURL;
URL.createObjectURL = function (blob) {
    const url = createURL.call(this, blob);
    created.push({ blob, url });
    return url;
};
const sourceOptions = {
    source, href: "OPS/text/page.xhtml", mediaType: "application/xhtml+xml", resolveHref: resolveEpubHref,
    async readResource(path) {
        reads.push(path);
        return bookFiles.get(path) ?? null;
    },
};
let view;
try {
    view = await prepareOriginalDocument({ ...sourceOptions, signal: new AbortController().signal });
    assert.deepEqual(view.viewport, { width: 640, height: 800 }, "first author viewport wins");
    const doc = parseHTML(view.html).document;
    assert.equal(doc.querySelector("ruby rt")?.textContent, "やま");
    assert.equal(doc.querySelector("figure figcaption")?.textContent, "原图图注");
    assert.match(doc.querySelector("figure img")?.getAttribute("src") ?? "", /^(?:blob:|data:image\/png;)/);
    assert.deepEqual([...new Set(reads)].sort(), ["OPS/art/local.png", "OPS/css/base.css", "OPS/font/book.woff2"],
        "only ordinary package-local stylesheet, image and font are read");
    assert.equal(doc.querySelector("script"), null);
    assert.equal(doc.querySelector('img[alt="在线插图"]')?.getAttribute("src") || "", "");
    assert.equal(doc.querySelector('img[alt="文件插图"]')?.getAttribute("src") || "", "");
    const csp = [...doc.querySelectorAll("meta")].find(node =>
        node.getAttribute("http-equiv")?.toLowerCase() === "content-security-policy");
    assert.ok(csp);
    assert.match(csp.getAttribute("content"), /(?:^|;)\s*script-src\s+'none'(?:;|$)/);
    assert.match(csp.getAttribute("content"), /(?:^|;)\s*default-src\s+'none'(?:;|$)/);
    const generatedCss = [
        ...[...doc.querySelectorAll("style")].map(style => style.textContent),
        ...await Promise.all(created.filter(({ blob }) => blob.type === "text/css").map(({ blob }) => blob.text())),
    ].join("\n");
    assert.match(generatedCss, /[;{\s]writing-mode\s*:\s*vertical-rl/);
    assert.match(generatedCss, /width\s*:\s*90%/);
    assert.doesNotMatch(generatedCss, /example\.invalid/);
    assert.ok(created.some(({ blob }) => blob.type === "font/woff2"), "the packaged custom font got a scoped URL");
    const countBeforeSearch = created.length;
    const textView = await prepareOriginalDocument({ ...sourceOptions, textOnly: true, signal: new AbortController().signal });
    try {
        const searchable = parseHTML(textView.html).document;
        assert.equal(searchable.querySelector("figure figcaption")?.textContent, "原图图注");
        assert.equal(searchable.querySelector("figure img")?.getAttribute("alt"), "原图");
        assert.equal(created.length, countBeforeSearch, "text-only preparation does not create resource URLs");
        assert.equal(reads.length, 3, "search does not deplete the archive resource budget");
    } finally {
        textView.dispose();
    }
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(() => prepareOriginalDocument({ ...sourceOptions, signal: controller.signal }), { name: "AbortError" });
    assert.equal(reads.length, 3, "aborted preparation never reads additional package resources");
} finally {
    view?.dispose();
    URL.createObjectURL = createURL;
}
for (const { url } of created) assert.equal(resolveObjectURL(url), undefined, "closing the book releases its local URL");
console.log("Original EPUB: book-local image, stylesheet and font; structural markup, denied remote resources, CSP, abort and URL cleanup passed");
