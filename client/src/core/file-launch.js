/** True only for the manifest's cold file-launch route; retain all other URL state. */
export function consumeFileLaunchMarker(currentURL, history) {
    const url = new URL(currentURL);
    if (!url.searchParams.getAll("open-file").includes("1")) return false;
    url.searchParams.delete("open-file");
    try { history.replaceState(history.state, "", url.href); }
    catch { /* The marker remains usable if this browser will not replace the URL. */ }
    return true;
}

/**
 * Start observing the platform before app initialization. One delivery waits
 * for the previous one to finish, including errors. Never wait for an OS
 * event on ordinary startup: browsers also deliver empty params for app icons.
 */
export function registerFileLaunch(queue, { openFiles, onError, maxSize, getGeneration = () => 0 }) {
    let seenFiles = false;
    let tail = Promise.resolve();
    let ready;
    const initialized = new Promise(resolve => { ready = resolve; });
    const report = (reason, name) => {
        try { onError(reason, name); }
        catch { /* A notification must not poison the following launch. */ }
    };
    try {
        queue?.setConsumer?.(params => {
            const handles = Array.from(params?.files ?? []);
            if (!handles.length) return;
            seenFiles = true;
            const generation = getGeneration();
            const isCurrent = () => generation === getGeneration();
            tail = tail.then(async () => {
                if (!await initialized || !isCurrent()) return;
                const files = [];
                for (const handle of handles) {
                    let file;
                    try { file = await handle.getFile(); }
                    catch {
                        if (!isCurrent()) return;
                        report("read", handle?.name);
                        continue;
                    }
                    if (!isCurrent()) return;
                    if (!(file instanceof File) || !/\.epub$/i.test(file.name) || !file.size) {
                        report("invalid", file?.name || handle?.name);
                    } else if (file.size > maxSize) {
                        report("large", file.name);
                    } else {
                        files.push(file);
                    }
                }
                if (files.length && isCurrent()) await openFiles(files, handles.length > 1);
            }).catch(() => report("invalid"));
        });
    } catch { /* API missing/disabled: the ordinary picker and drag/drop still work. */ }
    return {
        get hasFiles() { return seenFiles; },
        ready() { ready(true); },
        fail() { ready(false); },
    };
}
