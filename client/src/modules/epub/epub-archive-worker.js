import JSZip from "jszip";
import { guardedEpubArchive } from "../../../../shared/core/file/epub-budget.js";

let archive;
let queue = Promise.resolve();
const reads = new Map();

self.onmessage = ({ data }) => {
    if (data.cancelRead !== undefined) {
        reads.get(data.cancelRead)?.abort();
        return;
    }
    const read = new AbortController();
    reads.set(data.read, read);
    queue = queue.then(async () => {
        try {
            read.signal.throwIfAborted();
            if (data.file) {
                archive = guardedEpubArchive(await JSZip.loadAsync(await data.file.arrayBuffer()), data.limits);
                self.postMessage({ id: data.id, paths: Object.keys(archive.files) });
            } else {
                const content = await archive.file(data.path).async(data.format, data.maxBytes, read.signal);
                self.postMessage({ id: data.id, content }, content instanceof Uint8Array ? [content.buffer] : []);
            }
        } catch (error) {
            if (!read.signal.aborted) self.postMessage({ id: data.id, code: error.code, error: error.message });
        } finally {
            reads.delete(data.read);
        }
    });
};
