import * as CONFIG from "../../config/index.js";
import { exportLibraryVolumes, restoreLibraryVolume } from "./library-backup.js";

export function installBackupControls(container, db, refresh) {
    const label = key => getComputedStyle(document.documentElement).getPropertyValue(`--ui_library_backup_${key}`).trim();
    const exportButton = document.createElement("button");
    const restoreButton = document.createElement("button");
    exportButton.type = restoreButton.type = "button";
    function refreshLabels() {
        exportButton.textContent = label("export");
        restoreButton.textContent = label("restore");
    }
    refreshLabels();
    const observer = new MutationObserver(refreshLabels);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-lang"] });
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".zip";
    input.hidden = true;
    restoreButton.onclick = () => input.click();
    container.replaceChildren(exportButton, restoreButton, input);

    function showDialog(title) {
        const dialog = document.createElement("dialog");
        dialog.className = "library-backup-dialog";
        dialog.setAttribute("aria-label", title);
        const heading = document.createElement("h3");
        heading.textContent = title;
        const status = document.createElement("p");
        status.setAttribute("role", "status");
        status.textContent = label("working");
        const close = document.createElement("button");
        close.type = "button";
        close.textContent = label("close");
        close.onclick = () => dialog.close();
        dialog.append(heading, status, close);
        dialog.addEventListener("close", () => dialog.remove(), { once: true });
        container.parentElement.append(dialog);
        dialog.showModal();
        return { dialog, status, close };
    }

    exportButton.onclick = async () => {
        const { dialog, status, close } = showDialog(label("export"));
        const controller = new AbortController();
        let volumes = exportLibraryVolumes(db, controller.signal);
        const excluded = new Map();
        const without = document.createElement("button");
        without.type = "button";
        without.hidden = true;
        without.textContent = label("without");
        dialog.append(without);
        const download = document.createElement("a");
        const next = document.createElement("button");
        next.type = "button";
        next.textContent = label("next");
        next.hidden = download.hidden = true;
        dialog.append(download, next);
        let volume = 0;
        let total = null;
        let preparing = false;
        let url;
        const requested = new Set();
        const counts = () => `${label("export_requested")}: ${requested.size}${total === null ? "" : "/" + total}`;
        const enableClose = () => {
            dialog.removeEventListener("cancel", stop);
            close.disabled = false;
            close.textContent = label("close");
            close.onclick = () => dialog.close();
        };
        const finishStop = () => {
            status.textContent = `${label("export_cancelled")} · ${counts()}`;
            enableClose();
            close.focus();
        };
        function stop(event) {
            event.preventDefault();
            if (controller.signal.aborted) return;
            controller.abort();
            next.hidden = without.hidden = download.hidden = true;
            close.disabled = true;
            if (preparing) status.textContent = `${label("export_stopping")} · ${counts()}`;
            else finishStop();
        }
        close.textContent = label("export_cancel");
        close.onclick = stop;
        dialog.addEventListener("cancel", stop);
        function releaseVolume() {
            if (url) URL.revokeObjectURL(url);
            url = undefined;
        }
        dialog.addEventListener("close", () => {
            controller.abort();
            releaseVolume();
        }, { once: true });
        async function prepare() {
            if (controller.signal.aborted || preparing) return;
            preparing = true;
            next.hidden = download.hidden = true;
            status.textContent = label("working");
            releaseVolume();
            try {
                const { value, done } = await volumes.next();
                if (controller.signal.aborted) return;
                if (done) {
                    status.textContent = label("empty");
                    enableClose();
                    return;
                }
                url = URL.createObjectURL(value.blob);
                download.href = url;
                volume = value.volume.index;
                total = value.volume.total;
                download.download = `simplereader-library-${value.volume.setId.slice(0,8)}-${volume}-of-${total}.zip`;
                download.textContent = `${label("download")} (${volume}/${total})`;
                const line = () => counts() + (excluded.size ? " · " + label("excluded") + ": " + [...excluded.values()].join(", ") : "");
                status.textContent = line();
                download.hidden = false;
                download.onclick = () => {
                    requested.add(volume);
                    status.textContent = line();
                    next.hidden = !value.hasMore;
                    if (!value.hasMore) enableClose();
                };
            } catch (error) {
                if (controller.signal.aborted) return;
                status.textContent = label("failed") + " · " + error.message;
                if (error.invalid && error.remaining > 0 && volume === 0) {
                    without.hidden = false;
                    without.onclick = () => {
                        without.hidden = true;
                        for (const item of error.invalid) excluded.set(item.key, item.name);
                        volumes = exportLibraryVolumes(db, controller.signal, new Set(excluded.keys()));
                        return prepare();
                    };
                } else enableClose();
            } finally {
                preparing = false;
                if (controller.signal.aborted) finishStop();
            }
        }
        next.onclick = prepare;
        await prepare();
    };

    input.onchange = async () => {
        const file = input.files[0];
        input.value = "";
        if (!file || CONFIG.CONST_CONFIG.ANONYMOUS_MODE) return;
        const { dialog, status, close } = showDialog(label("restore"));
        const controller = new AbortController();
        const stop = (event) => {
            event.preventDefault();
            controller.abort();
            close.disabled = true;
            status.textContent = label("stopping");
        };
        close.textContent = label("cancel");
        close.onclick = stop;
        dialog.addEventListener("cancel", stop);
        try {
            const result = await restoreLibraryVolume(db, file, controller.signal);
            const summary = result.cancelled ? label("cancelled")
                : result.failed.length ? label("partial") : result.volume ? label("finished") : label("legacy");
            const failures = result.failed.map(({ name, error }) => `${name}: ${error?.code === "conflict" ? label("conflict") : error?.message ?? label("failed")}`).join(", ");
            let volumesText = "";
            if (result.volume) {
                const { setId, index, total } = result.volume;
                const prefix = `simplereader:backup-set:${setId}:${total}:`;
                try {
                    if (!result.cancelled && !result.failed.length) localStorage.setItem(prefix + index, "1");
                    const present = [], missing = [];
                    for (let i = 1; i <= total; i++) (localStorage.getItem(prefix + i) ? present : missing).push(i);
                    const describe = values => values.length > 24 ? values.slice(0, 24).join(", ") + ` … (${label("total")} ${values.length})` : values.join(", ");
                    volumesText = ` · ${label("volume")} ${index}/${total} (${setId.slice(0,8)}) · ${label("received")}: ${describe(present) || "0"} · ${label("missing")}: ${describe(missing) || "0"}`;
                } catch {
                    volumesText = ` · ${label("volume")} ${index}/${total} · ${label("untracked")}`;
                }
            }
            status.textContent = `${summary} · ${label("added")} ${result.added} · ${label("skipped")} ${result.skipped}${result.skipped ? " · " + label("keep") : ""}${volumesText}${failures ? ` · ${failures}` : ""}`;
            await refresh();
        } catch (error) {
            status.textContent = `${label("failed")} · ${error.message}`;
        } finally {
            dialog.removeEventListener("cancel", stop);
            close.disabled = false;
            close.textContent = label("close");
            close.onclick = () => dialog.close();
            close.focus();
        }
    };
    return () => observer.disconnect();
}
