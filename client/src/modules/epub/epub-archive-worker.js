import JSZip from "jszip";
import { guardedEpubArchive } from "../../../../shared/core/file/epub-budget.js";

let archive;
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
    queue = queue.then(async () => {
        try {
            if (data.file) {
                archive = guardedEpubArchive(await JSZip.loadAsync(await data.file.arrayBuffer()), data.limits);
                self.postMessage({ id: data.id, paths: Object.keys(archive.files) });
            } else {
                const content = await archive.file(data.path).async(data.format);
                self.postMessage({ id: data.id, content }, content instanceof Uint8Array ? [content.buffer] : []);
            }
        } catch (error) {
            self.postMessage({ id: data.id, code: error.code, error: error.message });
        }
    });
};
