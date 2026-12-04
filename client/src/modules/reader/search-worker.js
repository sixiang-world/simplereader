import { findMatchingLine } from "./search-matcher.js";

self.onmessage = ({ data }) => {
    try {
        self.postMessage({ result: findMatchingLine(data.lines, data.pattern, data.useRegex) });
    } catch (error) {
        self.postMessage({ error: error instanceof SyntaxError ? "invalid" : "failed" });
    }
};
