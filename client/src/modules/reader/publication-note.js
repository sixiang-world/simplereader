// An endnote may live in a declared XHTML file outside the reading order.
// Give it its own disposable document, rather than inventing another chapter.
import { prepareOriginalResource } from "../epub/original-renderer.js";

export function publicationNoteViewer(pkg, signal, toSpine, reportError) {
    let modal, stage, pending;
    function close() {
        pending?.abort();
        pending = null;
        stage?.dispose();
        stage = null;
        if (modal?.open) modal.close();
        modal?.remove();
        modal = null;
    }
    async function open(target) {
        pending?.abort();
        const attempt = new AbortController();
        pending = attempt;
        const guard = AbortSignal.any([signal, attempt.signal]);
        let candidate, slot;
        try {
            candidate = await prepareOriginalResource(pkg, target.path, { signal: guard });
            guard.throwIfAborted();
            if (!modal) {
                const doc = document,
                    zh = doc.documentElement.dataset.lang !== "en";
                modal = doc.createElement("dialog");
                modal.className = "epub-reference-dialog";
                modal.setAttribute("aria-label", zh ? "书中参考内容" : "Book reference");
                const done = doc.createElement("button");
                done.type = "button";
                done.textContent = zh ? "返回正文" : "Back to reading";
                done.onclick = close;
                modal.append(done);
                const escape = (e) => {
                    if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        close();
                    }
                };
                modal.addEventListener("keydown", escape);
                modal.addEventListener("cancel", (e) => {
                    e.preventDefault();
                    close();
                });
                doc.body.append(modal);
                modal.showModal();
                done.focus();
            }
            slot = document.createElement("div");
            slot.className = "epub-reference-content";
            modal.append(slot);
            await candidate.mount(slot, {
                onNavigate: (link) => {
                    if (!toSpine(link)) void open(link);
                    else close();
                },
                onKeyDown: (e) => {
                    if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        close();
                    }
                },
            });
            guard.throwIfAborted();
            stage?.dispose();
            for (const other of modal.querySelectorAll(".epub-reference-content"))
                if (other !== slot) other.remove();
            stage = candidate;
            candidate = null;
            slot = null;
            if (target.fragment) stage.goTo({ fragment: target.fragment });
            return true;
        } catch (e) {
            if (!guard.aborted) {
                if (!stage) close();
                reportError(e);
            }
            return false;
        } finally {
            if (pending === attempt) pending = null;
            candidate?.dispose();
            slot?.remove();
        }
    }
    return { open, close };
}
