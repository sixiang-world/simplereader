/** Original EPUB rendition metadata. Re-read the OPF: the text converter's chapter list
 * deliberately excludes some foreign/image spine items and flattens itemref properties. */
import { resolveEpubHref } from '../../../../shared/core/file/epub-path.js';
import { checkEpubAbort } from '../../../../shared/core/file/epub-budget.js';

const cache = new WeakMap();
const formats = new Set(['application/xhtml+xml', 'text/html', 'image/svg+xml', 'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
const IDPF = 'http://www.idpf.org/2008/embedding';
const ADOBE = 'http://ns.adobe.com/pdf/enc#RC';
const children = (node, tag) => Array.from(node?.children ?? []).filter(el => el.localName === tag);
const tokens = el => (el?.getAttribute('properties') ?? '').trim().split(/\s+/).filter(Boolean);
const attr = (node, name) => node?.getAttribute(name) || '';
const font = type => /^(font\/|application\/(?:x-font-|font-|vnd\.ms-(?:opentype|fontobject)))/i.test(type);

// UTF-16 with or without BOM is legal for XML content. ZIP paths and ordinary CSS are not recoded.
function decodeXml(bytes) {
    const be = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 60);
    const le = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 60 && bytes[1] === 0);
    return new TextDecoder(be ? 'utf-16be' : le ? 'utf-16le' : 'utf-8').decode(bytes);
}
function parse(xml, zip) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    zip.checkDocument(doc);
    if (doc.documentElement?.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length) throw new Error('Invalid EPUB package XML');
    return doc;
}
function pick(values, prefix, global, allowed, fallback) {
    const override = values.filter(v => v.startsWith(prefix)).map(v => v.slice(prefix.length)).find(v => allowed.includes(v));
    return override || (allowed.includes(global) ? global : fallback);
}
async function fontKeys(pkg, identifier, opf, signal) {
    const info = pkg.zip.file('META-INF/encryption.xml');
    const keys = new Map();
    if (!info) return keys;
    const doc = parse(decodeXml(await info.async('bytes', undefined, signal)), pkg.zip);
    const byName = (n, name) => n.getElementsByTagNameNS('*', name);
    let hash, uuidKey;
    for (const entry of byName(doc, 'EncryptedData')) {
        const algorithm = attr(byName(entry, 'EncryptionMethod')[0], 'Algorithm');
        const rawPath = attr(byName(entry, 'CipherReference')[0], 'URI');
        const path = resolveEpubHref(rawPath)?.path;
        if (!path) continue;
        // Unknown encryption is not guessed or worked around. Only standard EPUB font embedding is supported.
        let value = null;
        if (algorithm === IDPF && identifier && globalThis.crypto?.subtle) {
            hash ??= new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(identifier.replace(/[\t\n\r ]/g, ''))));
            value = { key: hash, length: 1040 };
        } else if (algorithm === ADOBE) {
            const ids = [identifier, ...Array.from(byName(opf, 'identifier'), el => el.textContent || '')];
            const uuid = ids.map(s => s.trim().replace(/^urn:uuid:/i, '')).find(s => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s));
            if (uuid) {
                uuidKey ??= Uint8Array.from(uuid.replace(/-/g, '').match(/../g), byte => parseInt(byte, 16));
                value = { key: uuidKey, length: 1024 };
            }
        }
        keys.set(path, value);
    }
    return keys;
}

export async function openOriginalPublication(pkg, { signal } = {}) {
    checkEpubAbort(signal);
    if (cache.has(pkg)) return cache.get(pkg);
    const opf = pkg.zip.file(pkg.opfPath);
    if (!opf) throw new Error('EPUB package not found');
    const doc = parse(decodeXml(await opf.async('bytes', undefined, signal)), pkg.zip);
    const root = doc.documentElement;
    const metadata = children(root, 'metadata')[0];
    const meta = new Map(children(metadata, 'meta').filter(el => !el.hasAttribute('refines')).map(el => [attr(el, 'property'), el.textContent.trim()]));
    const identifier = children(metadata, 'identifier').find(el => attr(el, 'id') === attr(root, 'unique-identifier'))?.textContent || '';
    const byId = new Map();
    const byPath = new Map();
    for (const el of children(children(root, 'manifest')[0], 'item')) {
        const id = attr(el, 'id');
        const path = resolveEpubHref(attr(el, 'href'), pkg.opfPath)?.path;
        if (!id || !path) continue;
        const item = { id, path, href: path, mediaType: attr(el, 'media-type').toLowerCase(), properties: tokens(el), fallback: attr(el, 'fallback') };
        byId.set(id, item);
        byPath.set(path, item);
    }
    const encrypted = await fontKeys(pkg, identifier, doc, signal);
    const opfSpine = children(root, 'spine')[0];
    const pageProgression = pick([], '', attr(opfSpine, 'page-progression-direction'), ['rtl', 'ltr'], 'default');
    const spine = [];
    const occurrences = new Map();
    for (const itemref of children(opfSpine, 'itemref')) {
        const idref = attr(itemref, 'idref');
        let item = byId.get(idref);
        const seen = new Set();
        while (item && !formats.has(item.mediaType) && !seen.has(item.id)) { seen.add(item.id); item = byId.get(item.fallback); }
        if (!item || !formats.has(item.mediaType)) continue;
        const props = tokens(itemref);
        const layout = pick(props, 'rendition:layout-', meta.get('rendition:layout'), ['pre-paginated', 'reflowable'], 'reflowable');
        const occurrence = occurrences.get(item.path) ?? 0;
        occurrences.set(item.path, occurrence + 1);
        spine.push({ ...item, idref, occurrence, linear: attr(itemref, 'linear') !== 'no', layout: layout === 'pre-paginated' ? 'fixed' : 'reflowable',
            spread: pick(props, 'rendition:spread-', meta.get('rendition:spread'), ['none','auto','both','portrait','landscape'], 'auto'),
            orientation: pick(props, 'rendition:orientation-', meta.get('rendition:orientation'), ['portrait','landscape','auto'], 'auto'),
            pageSpread: props.map(s => s.replace(/^rendition:/, '')).find(s => /^page-spread-(?:left|right|center)$/.test(s))?.slice(12) || '',
        });
    }
    if (!spine.length) throw new Error('No supported EPUB spine documents');
    async function readResource(path, readSignal) {
        checkEpubAbort(readSignal);
        const item = byPath.get(path);
        if (!item) return null; // only resources the publication actually declared
        const entry = pkg.zip.file(path);
        if (!entry) return null;
        const scheme = encrypted.get(path);
        if (encrypted.has(path) && (!scheme || !font(item.mediaType))) return null;
        const bytes = await entry.async('bytes', undefined, readSignal);
        checkEpubAbort(readSignal);
        if (scheme) {
            for (let i = 0; i < Math.min(bytes.length, scheme.length); i++) bytes[i] ^= scheme.key[i % scheme.key.length];
        }
        return { blob: new Blob([bytes], { type: item.mediaType }), mediaType: item.mediaType };
    }
    function auxiliary(path) {
        const item = byPath.get(path);
        if (!item || !['application/xhtml+xml', 'text/html', 'image/svg+xml'].includes(item.mediaType)) return null;
        return { ...item, occurrence: 0, linear: false, layout: meta.get('rendition:layout') === 'pre-paginated' ? 'fixed' : 'reflowable',
            pageSpread: '', spread: 'none', orientation: 'auto' };
    }
    const pub = { getAuxiliaryItem: auxiliary, metadata: pkg.metadata, spine, toc: pkg.tocEntries ?? [], pageProgression, resolve: resolveEpubHref, readResource,
        async getDocument(index, { signal: readSignal } = {}) {
            const item = typeof index === 'number' ? spine[index] : auxiliary(index);
            if (!item || !pkg.zip.file(item.path)) throw new Error(`EPUB chapter not found: ${index}`);
            if (encrypted.has(item.path)) throw new Error('Encrypted EPUB document not supported');
            if (item.mediaType.startsWith('image/') && item.mediaType !== 'image/svg+xml') {
                // Generate an ordinary local image reference. The same package asset filter as XHTML then applies.
                const basename = encodeURIComponent(item.path.split('/').pop());
                const source = `<html xmlns="http://www.w3.org/1999/xhtml"><head><style>html,body{margin:0}img{display:block;max-width:100%;height:auto;margin:auto}</style></head><body><img src="${basename}" alt=""/></body></html>`;
                return { source, href: item.path, mediaType: 'application/xhtml+xml' };
            }
            const source = decodeXml(await pkg.zip.file(item.path).async('bytes', undefined, readSignal));
            checkEpubAbort(readSignal);
            return { source, href: item.path, mediaType: item.mediaType };
        },
        close() { cache.delete(pkg); },
    };
    checkEpubAbort(signal);
    cache.set(pkg, pub);
    return pub;
}
