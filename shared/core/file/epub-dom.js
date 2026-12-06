/** Serialize an SVG from either a browser DOM or the build pipeline DOM. */
export function serializeEpubSvg(node) {
    if (!node.getAttribute("xmlns")) node.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    if (typeof XMLSerializer !== "undefined") return new XMLSerializer().serializeToString(node);
    // linkedom implements outerHTML rather than XMLSerializer. Keep this
    // adapter explicit instead of installing unrelated globals in Node.
    if (typeof node.outerHTML === "string") return node.outerHTML;
    throw new Error("The EPUB DOM adapter cannot serialize SVG");
}

/** Whitelist dimensions without retaining arbitrary book CSS in the reader DOM. */
export function getEpubImageDimensions(node) {
    const dimensions = Object.create(null);
    const parse = (raw, attribute = false) => {
        const match = /^(\d{1,5}(?:\.\d{1,4})?|\.\d{1,4})(px|%|em|rem)?$/i.exec(raw);
        if (!match) return null;
        const n = Number(match[1]);
        const unit = match[2]?.toLowerCase() ?? (attribute || n === 0 ? "px" : "");
        const cap = { px: 10000, "%": 100, em: 100, rem: 100 }[unit];
        return cap !== undefined && n <= cap ? n + unit : null;
    };
    for (const name of ["width", "height"]) {
        const length = parse((node.getAttribute(name) || "").trim(), true);
        if (length !== null) dimensions[name] = length;
    }
    for (const declaration of (node.getAttribute("style") || "").split(";")) {
        const colon = declaration.indexOf(":");
        if (colon < 0) continue;
        const name = declaration.slice(0, colon).trim().toLowerCase();
        if (name !== "width" && name !== "height") continue;
        const length = parse(declaration.slice(colon + 1).trim());
        if (length !== null) dimensions[name] = length;
    }
    return Object.entries(dimensions).map(([name, length]) => name + ":" + length);
}
