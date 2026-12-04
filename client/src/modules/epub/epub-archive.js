import { checkEpubDocument } from "../../../../shared/core/file/epub-budget.js";
import { WorkerRequests } from "../../utils/helpers/worker-requests.js";

export async function openEpubArchive(file, limits, signal) {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./epub-archive-worker.js", import.meta.url), { type: "module" });
    const requests = new WorkerRequests(worker);
    let nextRead = 0;
    signal.addEventListener("abort", () => requests.dispose(), { once: true });
    async function send(data, readSignal) {
        signal.throwIfAborted();
        readSignal?.throwIfAborted();
        const read = ++nextRead;
        const cancel = () => { if (!signal.aborted) worker.postMessage({ cancelRead: read }); };
        readSignal?.addEventListener("abort", cancel, { once: true });
        try {
            const reply = await requests.request({ ...data, read }, { signal: readSignal ?? signal });
            if (reply.error) throw Object.assign(new Error(reply.error), { code: reply.code });
            return reply;
        } finally {
            readSignal?.removeEventListener("abort", cancel);
        }
    }
    let paths;
    try {
        ({ paths } = await send({ file, limits }));
    } catch (error) {
        if (!signal.aborted) requests.dispose();
        throw error;
    }
    const entries = new Set(paths);
    return {
        checkDocument: doc => checkEpubDocument(doc, limits, signal),
        file(path) {
            signal.throwIfAborted();
            return entries.has(path) ? {
                async: async (format, maxBytes, readSignal) => (await send({ path, format, maxBytes }, readSignal)).content,
            } : null;
        },
    };
}
