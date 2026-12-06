// Lex CSS rather than replacing URL-shaped text inside comments, strings or selectors.
// CSS names/paths can be escaped; unhandled resource functions fail closed. CSP is an
// independent final boundary. @imports keep their original order and media/layer tail.
import { epubLimit } from "../../../../shared/core/file/epub-budget.js";

const space = /[\t\n\f\r ]/;
const nameChar = /[\w\u0080-\uFFFF-]/;
const aliases = new Set([
  "writing-mode",
  "text-orientation",
  "text-emphasis",
  "text-emphasis-style",
  "text-emphasis-color",
  "text-emphasis-position",
  "hyphens",
  "line-break",
  "word-break",
  "text-align-last",
  "text-underline-position",
]);
function escaped(s, i) {
  let j = i + 1;
  if (s[j] === "\r" && s[j + 1] === "\n") return ["", j + 2];
  if (/[\n\r\f]/.test(s[j] ?? "")) return ["", j + 1];
  if (/[\da-f]/i.test(s[j] ?? "")) {
    const start = j;
    while (j < s.length && j < start + 6 && /[\da-f]/i.test(s[j])) j++;
    const cp = parseInt(s.slice(start, j), 16);
    const value =
      cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? "�" : String.fromCodePoint(cp);
    if (s[j] === "\r" && s[j + 1] === "\n") j += 2;
    else if (j < s.length && space.test(s[j])) j++;
    return [value, j];
  }
  return [s[j] ?? "", Math.min(j + 1, s.length)];
}
function word(s, i) {
  let value = "";
  let j = i;
  while (j < s.length) {
    if (s[j] === "\\") {
      let item;
      [item, j] = escaped(s, j);
      value += item;
    } else if (nameChar.test(s[j])) value += s[j++];
    else break;
  }
  return [value, j];
}
function quoted(s, i) {
  const quote = s[i++];
  let value = "";
  while (i < s.length && s[i] !== quote) {
    if (s[i] === "\\") {
      let item;
      [item, i] = escaped(s, i);
      value += item;
    } else if (/[\n\r\f]/.test(s[i])) return [null, i];
    else value += s[i++];
  }
  return [i < s.length ? value : null, Math.min(i + 1, s.length)];
}
function commentEnd(s, i) {
  const n = s.indexOf("*/", i + 2);
  return n < 0 ? s.length : n + 2;
}
function trivia(s, i) {
  while (i < s.length) {
    if (space.test(s[i])) i++;
    else if (s.startsWith("/*", i)) i = commentEnd(s, i);
    else break;
  }
  return i;
}
function functionEnd(s, i) {
  let depth = 1;
  while (i < s.length && depth) {
    if (s[i] === '"' || s[i] === "'") [, i] = quoted(s, i);
    else if (s.startsWith("/*", i)) i = commentEnd(s, i);
    else if (s[i] === "\\") [, i] = escaped(s, i);
    else {
      if (s[i] === "(") depth++;
      if (s[i] === ")") depth--;
      i++;
    }
  }
  return i;
}
function target(s, i) {
  i = trivia(s, i);
  if (s[i] === "'" || s[i] === '"') return quoted(s, i);
  const [name, end] = word(s, i);
  if (name.toLowerCase() !== "url" || s[end] !== "(") return [null, i];
  const stop = functionEnd(s, end + 1);
  let j = trivia(s, end + 1);
  let path = "";
  if (s[j] === '"' || s[j] === "'") [path, j] = quoted(s, j);
  else
    while (j < stop && s[j] !== ")" && !space.test(s[j])) {
      if (s[j] === "\\") {
        let item;
        [item, j] = escaped(s, j);
        path += item;
      } else if (/['"(]/.test(s[j])) return [null, stop];
      else path += s[j++];
    }
  return [s[trivia(s, j)] === ")" ? path : null, stop];
}
function serialized(url) {
  return (
    'url("' + url.replace(/[\\"\n\r\f]/g, (c) => "\\" + c.charCodeAt(0).toString(16) + " ") + '")'
  );
}

// resolve(raw, kind) returns only our fresh blob: URL or a local fragment.
// css mode "sheet" allows @import; "value"/"inline" cannot import documents.
export async function rewriteOriginalCss(css, resolve, mode = "sheet", nesting = 0) {
  if (nesting > 12) return "none";
  if (css.length > 1024 * 1024) throw epubLimit("author stylesheet is too large");
  let out = "",
    i = 0,
    depth = 0,
    tokens = 0;
  const epubNamespaces = new Set();
  while (i < css.length) {
    if (++tokens > 350000) throw epubLimit("author stylesheet is too complex");
    const start = i,
      c = css[i];
    if (css.startsWith("/*", i)) {
      i = commentEnd(css, i);
      out += " ";
      continue;
    }
    if (c === "'" || c === '"') {
      [, i] = quoted(css, i);
      out += css.slice(start, i);
      continue;
    }
    if (c === "[" && mode === "sheet") {
      // srcdoc is HTML, so its EPUB namespaced XML attribute becomes a
      // literal epub:type. Preserve publisher namespace-aware selectors.
      const j = trivia(css, i + 1),
        [prefix, p] = word(css, j);
      if (epubNamespaces.has(prefix) && css[p] === "|") {
        const [local, end] = word(css, p + 1);
        if (local === "type") {
          out += "[epub\\:type";
          i = end;
          continue;
        }
      }
    }
    if (c === "@" || c === "\\" || nameChar.test(c)) {
      const at = c === "@";
      let raw;
      [raw, i] = word(css, at ? i + 1 : i);
      const name = raw.toLowerCase();
      if (at && name === "namespace" && mode === "sheet" && depth === 0) {
        let j = trivia(css, i),
          prefix = "";
        if (css[j] !== "'" && css[j] !== '"') {
          const [ident, end] = word(css, j);
          if (!(ident.toLowerCase() === "url" && css[end] === "(")) {
            prefix = ident;
            j = trivia(css, end);
          }
        }
        const [uri, end] = target(css, j);
        if (uri && css[trivia(css, end)] === ";") {
          if (uri === "http://www.idpf.org/2007/ops" && prefix) epubNamespaces.add(prefix);
          // Namespace identifiers are not network requests.
          out += css.slice(start, end);
          i = end;
          continue;
        }
      }
      if (at && name === "import") {
        const [p, end] = target(css, i);
        if (end > i) i = end;
        const asset = mode === "sheet" && depth === 0 && p ? await resolve(p, "css") : null;
        if (asset) {
          out += "@import " + serialized(asset);
          continue;
        }
        // Discard the entire import (including its optional media condition).
        while (i < css.length && css[i] !== ";" && css[i] !== "{") {
          if (css[i] === '"' || css[i] === "'") [, i] = quoted(css, i);
          else if (css[i] === "(") i = functionEnd(css, i + 1);
          else if (css.startsWith("/*", i)) i = commentEnd(css, i);
          else i++;
        }
        if (css[i] === ";") i++;
        out += " ";
        continue;
      }
      if (!at && name === "url" && css[i] === "(") {
        const [p, end] = target(css, start);
        i = end;
        const u = p && (await resolve(p, "asset"));
        out += u ? serialized(u) : "none";
        continue;
      }
      if (!at && css[i] === "(" && (name === "image-set" || name === "-webkit-image-set")) {
        const end = functionEnd(css, i + 1);
        const parts = [];
        let j = i + 1,
          part = j;
        while (j < end) {
          if (css[j] === "," || j === end - 1) {
            const item = css.slice(part, j);
            let p = trivia(item, 0),
              candidate = item;
            if (item[p] === "'" || item[p] === '"') {
              let raw;
              [raw, p] = quoted(item, p);
              const url = raw && (await resolve(raw, "image"));
              if (!url) {
                j++;
                part = j;
                continue;
              }
              // Never feed the generated blob URL back through the archive resolver.
              candidate =
                serialized(url) +
                (await rewriteOriginalCss(item.slice(p), resolve, "value", nesting + 1));
            } else candidate = await rewriteOriginalCss(item, resolve, "value", nesting + 1);
            parts.push(candidate);
            j++;
            part = j;
          } else if (css[j] === "'" || css[j] === '"') [, j] = quoted(css, j);
          else if (css[j] === "(") j = functionEnd(css, j + 1);
          else if (css.startsWith("/*", j)) j = commentEnd(css, j);
          else if (css[j] === "\\") [, j] = escaped(css, j);
          else j++;
        }
        out += parts.length ? name + "(" + parts.join(",") + ")" : "none";
        i = end;
        continue;
      }
      // These functions can fetch a URL encoded as a plain string rather
      // than a url() token. Do not pass through unprocessed network paths.
      if (
        !at &&
        css[i] === "(" &&
        ["src", "image", "paint", "-moz-element", "-webkit-canvas"].includes(name)
      ) {
        i = functionEnd(css, i + 1);
        out += "none";
        continue;
      }
      if (!at && name.startsWith("-epub-") && css[trivia(css, i)] === ":") {
        const prop = name.slice(6);
        if (prop === "text-orientation") {
          const colon = trivia(css, i);
          const [value, end] = word(css, trivia(css, colon + 1));
          const mapped = {
            "vertical-right": "mixed",
            "rotate-right": "sideways",
            "rotate-normal": "sideways",
          }[value.toLowerCase()];
          if (mapped) {
            out += "text-orientation:" + mapped;
            i = end;
            continue;
          }
        }
        if (aliases.has(prop)) {
          out += prop;
          continue;
        }
        if (prop === "text-combine" || prop === "text-combine-horizontal") {
          const colon = trivia(css, i);
          const [val, end] = word(css, trivia(css, colon + 1));
          if (
            ["all", "horizontal", "none"].includes(val.toLowerCase()) &&
            !/^[0-9]/.test(css[trivia(css, end)] || "")
          ) {
            out += "text-combine-upright:" + (val.toLowerCase() === "none" ? "none" : "all");
            i = end;
            continue;
          }
        }
      }
      out += css.slice(start, i);
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth = Math.max(0, depth - 1);
    out += c;
    i++;
  }
  return out;
}
