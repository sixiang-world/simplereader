import { checkEpubDocument } from "../../../../shared/core/file/epub-budget.js";
import { WorkerRequests } from "../../utils/helpers/worker-requests.js";

export async function openEpubArchive(file, limits, signal) {
    signal.throwIfAborted();
    const requests = new WorkerRequests(new Worker(new URL("./epub-archive-worker.js", import.meta.url), { type: "module" }));
    signal.addEventListener("abort", () => requests.dispose(), { once: true });
    async function send(data) {
        const reply = await requests.request(data, { signal });
        if (reply.error) throw Object.assign(new Error(reply.error), { code: reply.code });
        return reply;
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
            return entries.has(path) ? { async: async format => (await send({ path, format })).content } : null;
        },
    };
}
