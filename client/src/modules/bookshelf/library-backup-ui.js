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
        return { dialog, status };
    }

    exportButton.onclick = async () => {
        const { dialog, status } = showDialog(label("export"));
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
        let url;
        function releaseVolume() {
            if (url) URL.revokeObjectURL(url);
            url = undefined;
        }
        dialog.addEventListener("close", () => {
            controller.abort();
            releaseVolume();
        }, { once: true });
        async function prepare() {
            next.hidden = download.hidden = true;
            status.textContent = label("working");
            releaseVolume();
            try {
                const { value, done } = await volumes.next();
                if (controller.signal.aborted) return;
                if (done) {
                    status.textContent = label("empty");
                    return;
                }
                url = URL.createObjectURL(value.blob);
                download.href = url;
                download.download = `simplereader-library-${++volume}.zip`;
                download.textContent = `${label("download")} (${volume})`;
                status.textContent = excluded.size ? label("excluded") + ": " + [...excluded.values()].join(", ") : "";
                download.hidden = false;
                download.onclick = () => { next.hidden = !value.hasMore; };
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
                }
            }
        }
        next.onclick = prepare;
        await prepare();
    };

    input.onchange = async () => {
        const file = input.files[0];
        input.value = "";
        if (!file || CONFIG.CONST_CONFIG.ANONYMOUS_MODE) return;
        const { status } = showDialog(label("restore"));
        try {
            const result = await restoreLibraryVolume(db, file);
            const summary = result.failed.length ? label("partial") : label("finished");
            const failures = result.failed.map(({ name, error }) => `${name}: ${error?.code === "conflict" ? label("conflict") : error?.message ?? label("failed")}`).join(", ");
            status.textContent = `${summary} · ${label("added")} ${result.added} · ${label("skipped")} ${result.skipped}${result.skipped ? " · " + label("keep") : ""}${failures ? ` · ${failures}` : ""}`;
            await refresh();
        } catch (error) {
            status.textContent = `${label("failed")} · ${error.message}`;
        }
    };
    return () => observer.disconnect();
}
