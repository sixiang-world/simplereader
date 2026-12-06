// Non-executable original-layout EPUB documents. Parse as inert XML and serialize
// a small set of passive HTML/SVG/MathML elements, never the book's raw markup.
// The caller must use sandbox="allow-same-origin" (never allow-scripts).
import {
  checkEpubAbort,
  checkEpubDocument,
  EPUB_LIMITS,
  epubLimit,
  rethrowEpubControlError,
} from "../../../../shared/core/file/epub-budget.js";
import { resolveEpubHref } from "../../../../shared/core/file/epub-path.js";
import { rewriteOriginalCss } from "./original-css-resources.js";

const XHTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const MATH = "http://www.w3.org/1998/Math/MathML";
const XML = "http://www.w3.org/XML/1998/namespace";
const EPUB = "http://www.idpf.org/2007/ops";
const XLINK = "http://www.w3.org/1999/xlink";
const set = (s) => new Set(s.split(/\s+/));
const html = set(
  "html head title body main article section nav header footer aside address hgroup h1 h2 h3 h4 h5 h6 p div span br hr wbr pre blockquote q cite figure figcaption img picture source a b bdi bdo strong i em dfn abbr data time code var samp kbd center font big tt strike acronym nobr label fieldset legend sub sup u s small mark ruby rb rt rtc rp ins del dl dt dd ol ul li table caption colgroup col thead tbody tfoot tr th td details summary audio video track",
);
const voidTags = set("br hr wbr img source col track");
const svg = set(
  "svg g defs symbol use image view switch title desc a path rect circle ellipse line polyline polygon text tspan textPath linearGradient radialGradient stop pattern clipPath mask marker filter feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence",
);
const math = set(
  "math mrow mi mo mn ms mtext mspace mglyph mfrac msqrt mroot mstyle merror mpadded mphantom mfenced menclose msub msup msubsup munder mover munderover mmultiscripts mprescripts none mtable mtr mlabeledtr mtd maligngroup malignmark maction semantics annotation",
);
const attrs = set(
  "id class lang dir title role hidden tabindex alt width height sizes media type colspan rowspan span scope headers abbr start reversed value datetime open controls loop muted kind srclang label default loading decoding align valign bgcolor border cellpadding cellspacing hspace vspace face color size",
);
const svgAttrs = set(
  "viewBox preserveAspectRatio x y x1 y1 x2 y2 cx cy r rx ry dx dy d points transform vector-effect pathLength textLength lengthAdjust rotate text-anchor dominant-baseline alignment-baseline baseline-shift font-family font-size font-weight font-style letter-spacing word-spacing fill fill-rule fill-opacity stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity color display visibility overflow clip-path clip-rule mask filter marker-start marker-mid marker-end markerWidth markerHeight markerUnits orient refX refY gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity fx fy fr patternUnits patternContentUnits patternTransform clipPathUnits maskUnits maskContentUnits filterUnits primitiveUnits in in2 result mode operator k1 k2 k3 k4 stdDeviation values slope intercept amplitude exponent tableValues order kernelMatrix divisor bias targetX targetY edgeMode preserveAlpha surfaceScale diffuseConstant specularConstant specularExponent scale xChannelSelector yChannelSelector azimuth elevation flood-color flood-opacity lighting-color radius baseFrequency numOctaves seed stitchTiles requiredExtensions systemLanguage startOffset method spacing",
);
const svgPaint = set(
  "clip-path mask filter fill stroke marker-start marker-mid marker-end color stop-color flood-color lighting-color",
);
const mathAttrs = set(
  "display mathvariant mathsize mathcolor mathbackground scriptlevel displaystyle accent accentunder align columnalign columnlines columnspacing columnspan rowalign rowlines rowspacing rowspan frame framespacing equalcolumns equalrows stretchy symmetric fence separator form lspace rspace minsize maxsize largeop movablelimits linethickness bevelled notation open close separators lquote rquote encoding depth voffset",
);
const csp =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline' blob:; img-src blob:; font-src blob:; media-src blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
const limit = {
  resources: 384,
  bytes: 64 * 1024 * 1024,
  doc: 4 * 1024 * 1024,
  css: 1024 * 1024,
  depth: 12,
};
const extTypes = {
  css: "text/css",
  svg: "image/svg+xml",
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  woff: "font/woff",
  woff2: "font/woff2",
  otf: "font/otf",
  ttf: "font/ttf",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  ogv: "video/ogg",
  webm: "video/webm",
  wav: "audio/wav",
  vtt: "text/vtt",
};
const typeAlias = {
  "application/vnd.ms-opentype": "font/otf",
  "application/font-sfnt": "font/ttf",
  "application/x-font-ttf": "font/ttf",
  "application/x-font-truetype": "font/ttf",
  "application/x-font-otf": "font/otf",
  "application/font-woff": "font/woff",
  "application/x-font-woff": "font/woff",
  "image/jpg": "image/jpeg",
};
const types = new Set(Object.values(extTypes));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = (k, v) => " " + k + '="' + esc(v).replace(/"/g, "&quot;") + '"';
async function decodeAssetText(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const be = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] > 0);
  const le = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] > 0 && bytes[1] === 0);
  return new TextDecoder(be ? "utf-16be" : le ? "utf-16le" : "utf-8").decode(bytes);
}
function parseCandidates(input) {
  const out = [];
  let i = 0;
  while (i < input.length && out.length < 64) {
    while (i < input.length && /[\t\n\f\r ,]/.test(input[i])) i++;
    const start = i;
    while (i < input.length && !/[\t\n\f\r ]/.test(input[i])) i++;
    let url = input.slice(start, i),
      descriptor = "";
    if (url.endsWith(",")) url = url.replace(/,+$/, "");
    else {
      const begin = i;
      while (i < input.length && input[i] !== ",") i++;
      descriptor = input.slice(begin, i).trim();
    }
    if (url && (!descriptor || /^(?:\d+(?:\.\d+)?x|\.\d+x|\d+w)$/.test(descriptor)))
      out.push([url, descriptor]);
  }
  return out;
}
function parseXml(text, signal) {
  if (typeof text !== "string" || text.length > limit.doc)
    throw epubLimit("original document is too large");
  if (/<!ENTITY\s/i.test(text)) throw new Error("Custom XML entities are unsupported");
  const parser = new DOMParser();
  let doc = parser.parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length && /&[A-Za-z][\w]+;/.test(text)) {
    // Legacy XHTML names are resolved a single entity at a time, not by
    // parsing publication HTML as an active document or reading a DTD.
    const decoder = document.createElement("textarea"),
      cache = new Map();
    const fixed = text.replace(/&([A-Za-z][\w]{1,31});/g, (all, name) => {
      if (["amp", "lt", "gt", "quot", "apos"].includes(name)) return all;
      if (!cache.has(name)) {
        decoder.innerHTML = all;
        const decoded = decoder.textContent;
        cache.set(
          name,
          decoded === all
            ? all
            : Array.from(decoded, (c) => "&#" + c.codePointAt(0) + ";").join(""),
        );
      }
      return cache.get(name);
    });
    doc = parser.parseFromString(fixed, "application/xml");
  }
  if (doc.getElementsByTagName("parsererror").length)
    throw new Error("Invalid EPUB XHTML/SVG document");
  checkEpubDocument(doc, EPUB_LIMITS, signal);
  return doc;
}
function viewportOf(root, isSvg) {
  let w, h;
  if (isSvg) {
    [w, h] = ["width", "height"].map((k) =>
      Number(/^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(root.getAttribute(k) || "")?.[1]),
    );
    if (!(w > 0 && h > 0))
      [, , w, h] = (root.getAttribute("viewBox") || "")
        .trim()
        .split(/[\s,]+/)
        .map(Number);
  } else
    for (const m of root.getElementsByTagNameNS("*", "meta")) {
      if (m.getAttribute("name")?.toLowerCase() !== "viewport") continue;
      const v = m.getAttribute("content") || "";
      [w, h] = ["width", "height"].map((k) =>
        Number(new RegExp("(?:^|[,;\\s])" + k + "\\s*=\\s*(\\d+(?:\\.\\d+)?)", "i").exec(v)?.[1]),
      );
      break; // Only the first viewport meta is effective.
    }
  return w > 0 && h > 0 && w <= 32768 && h <= 32768 ? { width: w, height: h } : null;
}
export async function prepareOriginalDocument({
  source,
  href,
  mediaType,
  resolveHref = resolveEpubHref,
  readResource,
  signal,
  textOnly = false,
}) {
  checkEpubAbort(signal);
  const objects = new Set(),
    mapped = new Map(),
    rawCache = new Map(),
    encoded = new Map();
  let bytes = 0,
    embeddedBytes = 0,
    inlineCount = 0,
    created = 0,
    disposed = false;
  function dispose() {
    disposed = true;
    signal?.removeEventListener("abort", dispose);
    for (const url of objects) URL.revokeObjectURL(url);
    objects.clear();
    mapped.clear();
    rawCache.clear();
    encoded.clear();
  }
  function alive() {
    checkEpubAbort(signal);
    if (disposed) throw new Error("EPUB document disposed");
  }
  function make(blob) {
    alive();
    if (++created > limit.resources * 2) throw epubLimit("too many original-layout objects");
    const url = URL.createObjectURL(blob);
    objects.add(url);
    return url;
  }
  signal?.addEventListener("abort", dispose, { once: true });
  async function read(path) {
    if (rawCache.has(path)) return rawCache.get(path);
    if (rawCache.size + inlineCount >= limit.resources)
      throw epubLimit("too many original-layout resources");
    rawCache.set(path, null);
    let result;
    try {
      result = await readResource(path, signal);
    } catch (error) {
      rethrowEpubControlError(error);
      return null;
    }
    alive();
    const blob = result?.blob || result;
    if (!(blob instanceof Blob)) return null;
    bytes += blob.size;
    if (blob.size > EPUB_LIMITS.maxEntryBytes || bytes > limit.bytes)
      throw epubLimit("original-layout resource bytes");
    let mime = (result.mediaType || blob.type || "").split(";")[0].trim().toLowerCase();
    if (!mime || mime === "application/octet-stream")
      mime = extTypes[path.split(".").pop().toLowerCase()];
    mime = typeAlias[mime] || mime;
    if (!types.has(mime)) return null;
    const file = { blob, mime };
    rawCache.set(path, file);
    return file;
  }
  async function asset(raw, base, kind, chain, standaloneSvg = false) {
    alive();
    if (textOnly) return null;
    if (/^data:/i.test(raw)) {
      // Bundled inline raster art is common in EPUBs exported from HTML.
      // Decode only explicit raster MIME + base64. No arbitrary data:
      // source, SVG/XML, font, HTML or app URL is ever passed through.
      const comma = raw.indexOf(",");
      const media =
        comma > 0 &&
        comma < 64 &&
        /^data:(image\/(?:png|jpeg|gif|webp|avif|bmp));base64$/i
          .exec(raw.slice(0, comma))?.[1]
          .toLowerCase();
      if (!media || !["image", "asset"].includes(kind)) return null;
      if (standaloneSvg) {
        embeddedBytes += raw.length;
        if (embeddedBytes > 24 * 1024 * 1024) throw epubLimit("embedded SVG image/font bytes");
      }
      if (mapped.has(raw)) return standaloneSvg ? raw : mapped.get(raw);
      if (rawCache.size + ++inlineCount > limit.resources)
        throw epubLimit("too many original-layout resources");
      const base64 = raw.slice(comma + 1);
      if (!base64 || base64.length > 4 * 1024 * 1024 || !/^[A-Za-z0-9+/=\t\n\r ]+$/.test(base64))
        return null;
      let value;
      try {
        value = atob(base64);
      } catch {
        return null;
      }
      bytes += value.length;
      if (bytes > limit.bytes) throw epubLimit("original-layout resource bytes");
      const url = make(new Blob([Uint8Array.from(value, (c) => c.charCodeAt(0))], { type: media }));
      mapped.set(raw, url);
      return standaloneSvg ? raw : url;
    }
    if (raw.startsWith("#")) {
      return (kind === "asset" || kind === "fragment") && /^#[^\s"'()<>\\]+$/u.test(raw)
        ? raw
        : null;
    }
    const r = resolveHref(raw, base);
    if (!r || chain.includes(r.path) || chain.length > limit.depth) return null;
    const found = await read(r.path);
    if (!found) return null;
    const { blob, mime } = found;
    if (kind === "css" ? mime !== "text/css" : mime === "text/css") return null;
    if (kind === "image" && !mime.startsWith("image/")) return null;
    if (kind === "av" && !/^(audio|video)\//.test(mime)) return null;
    if (kind === "track" && mime !== "text/vtt") return null;
    if (kind === "svg" && mime !== "image/svg+xml") return null;
    // Browsers deliberately disallow external subresources in an SVG used
    // as an image. Embed *validated package* raster/font bytes in that SVG
    // instead of emitting a blob: URL that the image decoder cannot load.
    if (standaloneSvg && /^(image\/(png|jpeg|gif|webp|avif|bmp)|font\/)/.test(mime)) {
      embeddedBytes += blob.size;
      if (embeddedBytes > 24 * 1024 * 1024) throw epubLimit("embedded SVG image/font bytes");
      if (!encoded.has(r.path)) {
        const data = new Uint8Array(await blob.arrayBuffer()),
          chunks = [];
        for (let i = 0; i < data.length; i += 16384)
          chunks.push(String.fromCharCode(...data.subarray(i, i + 16384)));
        alive();
        encoded.set(r.path, "data:" + mime + ";base64," + btoa(chunks.join("")));
      }
      return encoded.get(r.path);
    }
    if (!mapped.has(r.path)) {
      const next = [...chain, r.path];
      let object;
      if (mime === "text/css") {
        if (blob.size > limit.css) throw epubLimit("author stylesheet is too large");
        const css = await rewriteOriginalCss(await decodeAssetText(blob), (url, type) =>
          asset(url, r.path, type, next),
        );
        object = make(new Blob([css], { type: "text/css" }));
      } else if (mime === "image/svg+xml") {
        if (blob.size > limit.doc) throw epubLimit("SVG is too large");
        const doc = parseXml(await decodeAssetText(blob), signal);
        if (doc.documentElement.namespaceURI !== SVG || doc.documentElement.localName !== "svg")
          return null;
        const clean = await nodeHtml(doc.documentElement, r.path, next, true);
        object = make(new Blob([clean], { type: mime }));
      } else object = make(blob.slice(0, blob.size, mime));
      mapped.set(r.path, object);
    }
    return mapped.get(r.path) + (r.fragment ? "#" + encodeURIComponent(r.fragment) : "");
  }
  async function attributes(el, n, ns, base, chain, standaloneSvg = false) {
    let out = "";
    for (const a of el.attributes) {
      const k = a.localName,
        v = a.value,
        ans = a.namespaceURI;
      if (ans === XML && k === "lang") {
        out += attr("xml:lang", v);
        if (!el.hasAttribute("lang")) out += attr("lang", v);
        continue;
      }
      if (ans === EPUB && k === "type") {
        out += attr("epub:type", v);
        continue;
      }
      if (ans && !(ans === XLINK && k === "href")) continue;
      if (k === "style") {
        if (textOnly) continue;
        const css = await rewriteOriginalCss(
          v,
          (u, t) => asset(u, base, t, chain, standaloneSvg),
          "inline",
        );
        if (css) out += attr("style", css);
      } else if (k === "href" && n === "a") {
        const r = resolveHref(v, base);
        if (r && !(ans === XLINK && el.hasAttribute("href")))
          out +=
            attr("href", "#") +
            attr("data-epub-path", r.path) +
            attr("data-epub-fragment", r.fragment || "") +
            attr("data-epub-href", r.path + (r.fragment ? "#" + r.fragment : ""));
      } else if (
        ns === SVG &&
        k === "href" &&
        (n === "image" ||
          n === "feImage" ||
          n === "use" ||
          n === "textPath" ||
          n === "linearGradient" ||
          n === "radialGradient" ||
          n === "pattern")
      ) {
        let u = null;
        if (v.startsWith("#")) u = await asset(v, base, "fragment", chain, standaloneSvg);
        else if (n === "image" || n === "feImage")
          u = await asset(v, base, "image", chain, standaloneSvg);
        else if (n === "use") u = await asset(v, base, "svg", chain, standaloneSvg);
        if (u) out += attr(ans === XLINK ? "xlink:href" : "href", u);
      } else if (k === "src" || k === "poster") {
        let kind;
        if ((k === "poster" && n === "video") || n === "img" || n === "mglyph") kind = "image";
        else if (n === "source") kind = el.parentNode?.localName === "picture" ? "image" : "av";
        else if (n === "audio" || n === "video") kind = "av";
        else if (n === "track") kind = "track";
        if (kind) {
          const u = await asset(v, base, kind, chain, standaloneSvg);
          if (u) out += attr(k, u);
        }
      } else if (k === "srcset" && (n === "img" || n === "source")) {
        const candidates = [];
        for (const [path, descriptor] of parseCandidates(v)) {
          const u = await asset(path, base, "image", chain, standaloneSvg);
          if (u) candidates.push(u + (descriptor ? " " + descriptor : ""));
        }
        if (candidates.length) out += attr(k, candidates.join(", "));
      } else if (ns === SVG && svgPaint.has(k)) {
        out += attr(
          k,
          await rewriteOriginalCss(v, (u, t) => asset(u, base, t, chain, standaloneSvg), "value"),
        );
      } else if (
        attrs.has(k) ||
        (n === "a" && k === "name") ||
        /^aria-[a-z-]+$/.test(k) ||
        (ns === SVG && svgAttrs.has(k)) ||
        (ns === MATH && mathAttrs.has(k))
      ) {
        out += attr(k, v);
      }
    }
    return out;
  }
  async function nodeHtml(node, base, chain, xml = false) {
    alive();
    if (node.nodeType === 3 || node.nodeType === 4) return esc(node.nodeValue);
    if (node.nodeType !== 1) return "";
    const n = node.localName,
      ns = node.namespaceURI;
    const isHTML = !ns || ns === XHTML;
    if ((isHTML || ns === SVG) && n === "style") {
      if (textOnly) return "";
      const type = node.getAttribute("type");
      if (type && type.toLowerCase() !== "text/css") return "";
      const css = await rewriteOriginalCss(node.textContent, (u, t) =>
        asset(u, base, t, chain, xml),
      );
      const media = node.hasAttribute("media") ? attr("media", node.getAttribute("media")) : "";
      if (ns === SVG || xml) return "<style" + media + ">" + esc(css) + "</style>";
      // XML and srcdoc have different text models. Keep range queries and
      // literal CSS strings containing angle brackets intact without feeding
      // such text back into the HTML parser as markup, in any namespace.
      if (css.includes("<")) {
        const url = make(new Blob([css], { type: "text/css" }));
        return '<link rel="stylesheet"' + attr("href", url) + media + ">";
      }
      return "<style" + media + ">" + css + "</style>";
    }
    if (isHTML && n === "link") {
      const rel = (node.getAttribute("rel") || "").toLowerCase().split(/\s+/);
      if (!rel.includes("stylesheet") || rel.includes("alternate") || node.hasAttribute("disabled"))
        return "";
      const u = await asset(node.getAttribute("href") || "", base, "css", chain);
      return u
        ? '<link rel="stylesheet"' +
            attr("href", u) +
            (node.hasAttribute("media") ? attr("media", node.getAttribute("media")) : "") +
            ">"
        : "";
    }
    if (isHTML && (n === "form" || n === "object")) {
      // EPUB 2/3 object fallbacks: a declared local illustration needs no
      // browsing context. Other objects/forms keep their passive text.
      if (n === "object" && node.hasAttribute("data")) {
        const url = await asset(node.getAttribute("data"), base, "image", chain);
        if (url)
          return "<img" + (await attributes(node, "img", ns, base, chain)) + attr("src", url) + ">";
      }
      let fallback = "";
      for (const child of node.childNodes) fallback += await nodeHtml(child, base, chain, xml);
      return fallback;
    }
    if (!(isHTML ? html.has(n) : ns === SVG ? svg.has(n) : ns === MATH && math.has(n))) return "";
    let a = await attributes(node, n, ns, base, chain, xml);
    if (ns === SVG && n === "svg")
      a += attr("xmlns", SVG) + attr("xmlns:xlink", XLINK) + attr("xmlns:epub", EPUB);
    if (ns === MATH && n === "math") a += attr("xmlns", MATH);
    if (n === "audio" || n === "video") a += ' preload="none"';
    let part = "<" + n + a + ">";
    if (isHTML && voidTags.has(n)) return part;
    for (const child of node.childNodes) part += await nodeHtml(child, base, chain, xml);
    return part + "</" + n + ">";
  }
  try {
    const input = parseXml(source, signal),
      root = input.documentElement;
    const isSvg = root.namespaceURI === SVG && root.localName === "svg";
    if (
      (!isSvg &&
        (root.localName !== "html" || (root.namespaceURI && root.namespaceURI !== XHTML))) ||
      (mediaType === "image/svg+xml" && !isSvg)
    )
      throw new Error("Unsupported original-layout document root");
    // A raster spine uses synthetic XHTML whose image intentionally refers to its own archive path.
    const chain = isSvg ? [href] : [],
      vp = viewportOf(root, isSvg);
    const bootstrap =
      '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy"' +
      attr("content", csp) +
      ">";
    let head = bootstrap,
      body = "",
      rootAttrs = "",
      direction = "",
      writingMode = "";
    if (isSvg) {
      head +=
        "<style>html,body{margin:0;height:100%}body>svg{display:block;width:100%;height:100%}</style>";
      body = "<body>" + (await nodeHtml(root, href, chain)) + "</body>";
    } else {
      rootAttrs = await attributes(root, "html", XHTML, href, chain);
      const children = Array.from(root.children),
        headEl = children.find((el) => el.localName === "head"),
        bodyEl = children.find((el) => el.localName === "body");
      if (!bodyEl) throw new Error("EPUB chapter has no body");
      direction = root.getAttribute("dir") || bodyEl.getAttribute("dir") || "";
      if (!/^(rtl|ltr|auto)$/.test(direction)) direction = "";
      for (const el of headEl?.children || [])
        if (["link", "style", "title"].includes(el.localName))
          head += await nodeHtml(el, href, chain);
      body = await nodeHtml(bodyEl, href, chain);
      const hint =
        /(?:^|;)\s*(?:-epub-)?writing-mode\s*:\s*(vertical-rl|vertical-lr|horizontal-tb)\b/i;
      writingMode =
        hint.exec(root.getAttribute("style") || bodyEl.getAttribute("style") || "")?.[1] || "";
    }
    alive();
    rawCache.clear();
    mapped.clear();
    encoded.clear();
    return {
      html: "<!doctype html><html" + rootAttrs + "><head>" + head + "</head>" + body + "</html>",
      viewport: vp,
      direction,
      writingMode,
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
