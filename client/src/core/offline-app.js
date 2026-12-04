function askWorker(worker) {
    return new Promise(resolve => {
        const channel = new MessageChannel();
        const done = value => { clearTimeout(timer); channel.port1.close(); resolve(value); };
        const timer = setTimeout(() => done(null), 3000);
        channel.port1.onmessage = ({ data }) => done(data);
        channel.port1.onmessageerror = () => done(null);
        try { worker.postMessage({ type: "reader:offline-status" }, [channel.port2]); }
        catch { done(null); }
    });
}

export async function setupOfflineApp(element) {
    if (!element || !import.meta.env?.PROD) return;
    const build = document.querySelector('meta[name="reader-build"]')?.content;
    if (!build) return;
    let message = "checking";
    const show = key => {
        message = key;
        element.dataset.offlineState = key;
        element.textContent = getComputedStyle(document.documentElement).getPropertyValue(`--ui_offline_${message}`).trim();
    };
    const observer = new MutationObserver(() => show(message));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-lang"] });
    if (!window.isSecureContext || !navigator.serviceWorker) { show("unavailable"); return; }
    show("checking");

    const sw = navigator.serviceWorker;
    const scope = new URL("./", document.baseURI);
    const script = new URL("reader-sw.js", scope);
    let registration;
    let updateFailed = false;
    let refreshNumber = 0;
    const listened = new WeakSet();
    const matches = worker => worker?.scriptURL === script.href;

    async function refresh() {
        const sequence = ++refreshNumber;
        const controller = sw.controller;
        if (registration?.scope !== scope.href) { show("failed"); return; }
        if (!matches(controller) || registration.active !== controller) {
            show(updateFailed ? "failed" : "checking");
            return;
        }
        const reply = await askWorker(controller);
        if (sequence !== refreshNumber || sw.controller !== controller) return;
        if (reply?.type === "reader:offline-status" && reply.scope === scope.href && reply.build === build && reply.ready === true) {
            show(matches(registration.waiting) ? "update" : updateFailed ? "kept" : "ready");
        } else {
            show(reply?.build && reply.build !== build ? "mismatch" : "failed");
        }
    }
    function inspectInstall() {
        const candidate = registration.installing;
        if (!matches(candidate) || listened.has(candidate)) return;
        listened.add(candidate);
        updateFailed = false;
        candidate.addEventListener("statechange", () => {
            if (candidate.state === "redundant" && registration.active !== candidate) updateFailed = true;
            refresh();
        });
    }
    try {
        registration = await sw.register(script.href, { scope: scope.href, updateViaCache: "none" });
    } catch {
        // An existing exact registration can still serve its committed
        // snapshot when offline or if an update check fails.
        registration = await sw.getRegistration(scope.href).catch(() => null);
        updateFailed = navigator.onLine;
    }
    if (registration?.scope !== scope.href) { show("failed"); return; }
    registration.addEventListener("updatefound", inspectInstall);
    sw.addEventListener("controllerchange", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
    inspectInstall();
    await refresh();
}
