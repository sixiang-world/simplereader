import assert from "node:assert/strict";
import JSZip from "jszip";
import {DOMParser, Node} from "linkedom";
import {EpubConverter} from "../client/src/modules/epub/epub-converter.js";
import {openOriginalPublication} from "../client/src/modules/epub/original-publication.js";
import {resolveEpubPosition} from "../client/src/modules/epub/epub-position.js";
import {TextProcessorCore} from "../shared/core/text/text-processor-core.js";
import {sourceSignature} from "../shared/core/text/source-position.js";
import {makePublication, mixed, bytes, gbkBody} from "./helpers/reading-compat.mjs";
import {needsTxtEncodingProbe, TXT_ENCODING_SAMPLE_VERSION} from "../client/src/modules/file/book-data.js";

Object.assign(globalThis,{DOMParser,Node,JSZip});
for (const [encoding,bom] of [["utf8",false],["utf8",true],["le",false],["le",true],["be",false],["be",true]]) {
    for (const nav of ["none","valid","empty"]) {
        const body = mixed + '<section id="group">前<p>中</p>后<a href="#note">注</a></section>';
        const file = new File([await makePublication({encoding,bom,nav,body})], "coverage.epub");
        const pkg = await EpubConverter.openPackage(file);
        assert.equal(pkg.metadata.title,"兼容性测试");
        assert.deepEqual(pkg.tocEntries.map(entry=>entry.label),[nav === "valid" ? "主动导航" : "章节目录"]);
        for(const step of [{}, {chapterIndex:0}]) {
            const result = await EpubConverter.convert(file,null,{package:pkg,...step});
            const chunks = result.htmlLines.filter(l=>!l.synthetic);
            assert.deepEqual(chunks.map(l=>l.content.replace(/<[^>]+>/g,"")),["第一章","BEFORE MIDDLE AFTER","前","中","后注"]);
            assert.match(chunks[1].content,/<em>MIDDLE<\/em>/);
            assert.match(chunks[4].content,/<a href="#note">注<\/a>/);
            assert.equal(result.fragmentToLine["OPS/navigation-history.xhtml#group"], chunks[2].lineNumber);
            const old = {...chunks[1].sourcePosition, signature:sourceSignature("MIDDLE")};
            assert.equal(resolveEpubPosition(result.htmlLines,old),chunks[1].lineNumber,"v6 inline bookmark resolves");
        }
        assert.equal(await EpubConverter.readFootnote(pkg,{path:"OPS/navigation-history.xhtml",fragment:"note"}),"脚注内容");
        const publication = await openOriginalPublication(pkg);
        assert.match((await publication.getDocument(0)).source, /BEFORE <em>MIDDLE<\/em> AFTER/);
        publication.close();
    }
}
const malformed = await JSZip.loadAsync(await makePublication());
malformed.file("OPS/book.opf","<not-a-package/>");
await assert.rejects(EpubConverter.openPackage(new File([await malformed.generateAsync({type:"uint8array"})],"bad.epub")), /Invalid EPUB/);
const detect = async parts => {
    const f = new File(parts,"fixture.txt");
    const {encoding,isEastern} = await TextProcessorCore.getLanguageAndEncodingFromBook(f);
    return {text:new TextDecoder(encoding).decode(await f.arrayBuffer()),isEastern,encoding};
};
assert.deepEqual(await TextProcessorCore.getLanguageAndEncodingFromBookBuffer(new ArrayBuffer(0)), {isEastern:false,encoding:"utf-8"});
assert.equal((await detect([])).encoding, "utf-8");
for (const header of [4300, 15555, 50001]) {
    for (const tail of [gbkBody, Buffer.from("这是一段中文正文")]) {
        const d=await detect(["A".repeat(header),tail]);
        assert.ok(d.text.endsWith("这是一段中文正文"),header + ": " + d.encoding);
        assert.equal(d.isEastern,true);
    }
}
const gb18030 = await detect(["A".repeat(5001),Buffer.from("d5e2cac7d2bbb6ced6d0cec4d5fdcec495328236","hex")]);
assert.ok(gb18030.text.endsWith("这是一段中文正文𠀀"), gb18030.encoding);
for(const enc of ["le","be"]) assert.equal((await detect([bytes("正文",enc,true)])).text,"正文");
assert.equal((await detect(["ASCII guide ".repeat(5000)])).encoding,"utf-8");
const row={data:{size:8114},encoding:"utf-8",isEastern:false};
assert.equal(needsTxtEncodingProbe(row,4096), true);
assert.equal(needsTxtEncodingProbe({...row,is_epub:true},4096), false);
assert.equal(needsTxtEncodingProbe({...row,txt_encoding_sample_version:TXT_ENCODING_SAMPLE_VERSION},4096), false);
assert.equal(needsTxtEncodingProbe({...row,encoding:"gb18030"},4096), false);
console.log("Reading compatibility: EPUB3/NCX, XML encodings × 3 rendition paths, mixed prose/links/notes, v6 source anchors, empty/long-header TXT and targeted cache migration passed.");
