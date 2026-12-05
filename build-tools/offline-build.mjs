import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";

const digest = content => createHash("sha256").update(content).digest("hex");
const relativeModule = /(?:\b(?:from|import)\s*|\bimport\s*\(\s*)["'](\.{1,2}\/[^"']+\.js)["']/g;

// These workers use importDependencies() with path strings, not static imports.
// Keep this short list of roots, then follow their relative ESM references.
const rawWorkerRoots = [
    "client/src/modules/database/db-worker.js",
    "client/src/modules/file/file-processor-worker.js",
    "client/src/utils/helpers/worker.js",
    "client/src/config/variables.js",
    "client/src/config/constants.js",
    "shared/core/file/file-processor-core.js",
    "shared/utils/logger.js",
];

function collectWorkerDependencies(outDir, paths, seen = new Set()) {
    for (const path of paths) {
        if (seen.has(path)) continue;
        seen.add(path);
        const source = readFileSync(join(outDir, path), "utf8");
        const deps = [...source.matchAll(relativeModule)].map(match => posix.normalize(posix.join(posix.dirname(path), match[1])));
        collectWorkerDependencies(outDir, deps, seen);
    }
    return seen;
}

export function buildOfflineAssets(root, outDir) {
    const from = path => readFileSync(join(root, path), "utf8");
    const read = path => readFileSync(join(outDir, path));
    const save = (path, content) => writeFileSync(join(outDir, path), content);
    const manifestPath = "client/manifests/PWA/manifest.json";
    const manifest = JSON.parse(from(manifestPath));
    // File actions resolve against the manifest's URL. Rebase when moving
    // the manifest to the build root, without assuming a domain or mount path.
    const sourceURL = new URL(manifestPath, "https://reader.invalid/");
    manifest.file_handlers = manifest.file_handlers.map(handler => {
        const action = new URL(handler.action, sourceURL);
        if (action.origin !== sourceURL.origin) throw Error("PWA file handler must stay in the app");
        return { ...handler, action: `.${action.pathname}${action.search}${action.hash}` };
    });
    Object.assign(manifest, { short_name: manifest.name, id: "./", start_url: "./", scope: "./",
        background_color: "#f5f4ef", theme_color: "#f5f4ef" });
    manifest.icons = manifest.icons.map(icon => ({ ...icon, src: icon.src.replace(/^\//, "") }));
    save("manifest.webmanifest", JSON.stringify(manifest));

    const html = read("index.html").toString("utf8")
        .replace(/<meta name="reader-build"[^>]*>/g, "")
        .replace(/<link rel="manifest"[^>]*>/, '<link rel="manifest" href="./manifest.webmanifest">');
    const compiled = readdirSync(join(outDir, "assets"), { withFileTypes: true })
        .filter(file => file.isFile() && !/^manifest-.*\.json$/.test(file.name))
        .map(file => "assets/" + file.name);
    const scripts = [...html.matchAll(/<script[^>]* src="\.\/(client\/lib\/[^"]+\.js)"/g)].map(match => match[1]);
    const images = readdirSync(join(outDir, "client/images")).filter(name => /\.png$/.test(name)).map(name => "client/images/" + name);
    const names = [...new Set([...compiled, ...scripts, ...images, ...collectWorkerDependencies(outDir, rawWorkerRoots),
        "manifest.webmanifest", "version.json", "help.json", "client/lib/opencc/full.js",
        "client/fonts/font_baseline_offsets.json", "client/fonts/LXGWWenKaiScreen_sub.woff2",
    ])].sort();
    const required = names.map(path => { const body = read(path); return [path, digest(body), body.byteLength]; });
    const worker = from("build-tools/reader-service-worker.js");
    const build = digest(JSON.stringify([required, html, worker])).slice(0, 20);
    const stamped = html.replace("</head>", `<meta name="reader-build" content="${build}">\n    </head>`);
    save("index.html", stamped);
    required.unshift(["index.html", digest(stamped), Buffer.byteLength(stamped)]);
    if (!scripts.length || !compiled.some(path => path.endsWith(".css"))) throw Error("Offline build: required entry assets not found");
    const bytes = required.reduce((sum, row) => sum + row[2], 0);
    save("reader-offline-assets.json", JSON.stringify({ build, bytes, required: required.map(([path, sha256, bytes]) => ({ path, sha256, bytes })) }, null, 2));
    save("reader-sw.js", `const BUILD = ${JSON.stringify(build)};\nconst REQUIRED = ${JSON.stringify(required.map(([path, hash]) => [path, hash]))};\n${worker}`);
    save("reader-sw-rollback.js", from("build-tools/reader-service-worker-rollback.js"));
    console.log(`[offline] ${required.length} required resources, ${(bytes / 1024 / 1024).toFixed(2)} MiB, build ${build}`);
}
