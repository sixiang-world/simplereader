// @ts-check

/** @typedef {{version: 1, kind: 'txt', line: number, signature: string}} SourcePosition */

/** @param {string} text */
export function sourceSignature(text) {
    const sample = text.trim().replace(/\s+/g, " ");
    let hash = 2166136261;
    for (let index = 0; index < Math.min(sample.length, 128); index++) {
        hash = Math.imul(hash ^ sample.charCodeAt(index), 16777619);
    }
    return (hash >>> 0).toString(16);
}

/** @param {unknown} value @returns {SourcePosition|null} */
export function parseSourcePosition(value) {
    if (!value || typeof value !== "object") return null;
    const position = /** @type {SourcePosition} */ (value);
    if (position.version !== 1 || typeof position.signature !== "string" || !/^[0-9a-f]{1,8}$/.test(position.signature)) return null;
    if (position.kind === "txt" && Number.isSafeInteger(position.line) && position.line >= 0) return position;
    return null;
}

/** @param {Array<{sourcePosition?: SourcePosition}>} lines @param {SourcePosition} position */
export function resolveSourcePosition(lines, position) {
    let signatureMatch = -1;
    for (let index = 0; index < lines.length; index++) {
        const candidate = lines[index]?.sourcePosition;
        if (!candidate || candidate.kind !== "txt" || candidate.signature !== position.signature) continue;
        if (candidate.line === position.line) return { index, exact: true };
        signatureMatch = signatureMatch === -1 ? index : -2;
    }
    return signatureMatch >= 0 ? { index: signatureMatch, exact: false } : null;
}
