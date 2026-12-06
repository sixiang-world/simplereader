import assert from "node:assert/strict";
import {withBrowserTest} from "./helpers/browser.mjs";
import {makePublication, mixed, gbkBody} from "./helpers/reading-compat.mjs";

const bytes = [...await makePublication({nav:"none",body:"<p>filler</p>".repeat(72) + mixed + "<p>tail</p>".repeat(60)})];
await withBrowserTest(async ({browser,baseURL})=>{
    const page = await browser.newPage();
    const boot = async () => {
        await page.goto(baseURL + "/?epub_original_layout=false&epub_chapter_mode=false");
        await page.waitForFunction(()=>document.querySelector("#dropzone-text")?.classList.contains("dropzone-text-text"));
        if(await page.locator(".changelog-popup").isVisible()) await page.keyboard.press("Escape");
    };
    try {
        await boot();
        const old = await page.evaluate(async bytes=>{
            const {bookshelf} = await import("/client/src/modules/bookshelf/bookshelf.js");
            const {writeBookProgress} = await import("/client/src/core/book-progress.js");
            const {sourceSignature} = await import("/shared/core/text/source-position.js");
            const file = new File([Uint8Array.from(bytes)], "upgrade-mixed.epub", {type:"application/epub+zip"});
            const id = "book:reading-upgrade";
            await bookshelf.db.putBook(id, file, true, false, {isEpub:true});
            // Persist the representation and exact no-fragment locator produced
            // by converter v6 for the test book's loose <em> element.
            const pos = {version:1,kind:"epub",path:"OPS/navigation-history.xhtml",occurrence:0,block:73,signature:sourceSignature("MIDDLE")};
            await bookshelf.db.updateProcessedBook(id,{name:id,is_epub:true,epubConverterVersion:6,file_content_chunks:[{content:"MIDDLE",sourcePosition:pos}]},(await bookshelf.db.getOriginalBook(id)).originalRevision);
            writeBookProgress(id,"position",JSON.stringify(pos));
            writeBookProgress(id,"bookmarks",JSON.stringify([{id:"v6-mark",title:"MIDDLE",position:pos}]));
            return {id,pos};
        },bytes);
        await boot();
        const result = await page.evaluate(async ({id,pos})=>{
            const {bookshelf} = await import("/client/src/modules/bookshelf/bookshelf.js");
            const C = await import("/client/src/config/index.js");
            const {resolveEpubPosition} = await import("/client/src/modules/epub/epub-position.js");
            const {readBookProgress} = await import("/client/src/core/book-progress.js");
            const ok=await bookshelf.openBook(id);
            const lines=C.VARS.FILE_CONTENT_CHUNKS;
            const target=resolveEpubPosition(lines,pos), mark=JSON.parse(readBookProgress(id,"bookmarks"))[0];
            const element=C.DOM_ELEMENT.GET_LINE(target);
            return {ok, staleMarker:(await bookshelf.db.getBook(id)).epubConverterVersion, expected:C.CONST_FILE.EPUB_CONVERTER_VERSION,
                content:lines[target]?.content,bookmark:resolveEpubPosition(lines,mark.position),target,
                resumed:element && element.getBoundingClientRect().bottom>0 && element.getBoundingClientRect().top<innerHeight};
        },old);
        assert.equal(result.ok,true);
        // EPUB reopen always renders the ZIP; it must not retain another full derived copy.
        assert.equal(result.staleMarker,6);
        assert.ok(result.expected>6);
        assert.match(result.content,/BEFORE <em>MIDDLE<\/em> AFTER/);
        assert.equal(result.bookmark,result.target);
        assert.equal(result.resumed,true);
        const txt=await page.evaluate(async gbk=>{
            const {bookshelf}=await import("/client/src/modules/bookshelf/bookshelf.js");
            const C = await import("/client/src/config/index.js");
            const {FileHandler}=await import("/client/src/modules/file/file-handler.js");
            const id="book:long-copyright", f=new File(["A".repeat(4300)+"\n",Uint8Array.from(gbk)],"legacy-header.txt",{type:"text/plain"});
            // An existing 2.9.0 raw/derived pair with the wrong ASCII-prefix guess.
            await bookshelf.db.putBook(id,f);
            const stores=C.CONST_DB.DB_STORES.map(s=>s.name);
            const record=await bookshelf.db.get([stores[0]],id);
            await bookshelf.db.put({...record,isEastern:false},{stores:{[stores[0]]:row=>row}});
            await bookshelf.db.updateProcessedBook(id,{name:id,encoding:"utf-8",is_eastern_lan:false,file_content_chunks:[{content:"stale"}]},record.originalRevision);
            const ok=await bookshelf.openBook(id);
            const text=C.VARS.FILE_CONTENT_CHUNKS.map(l=>l.content).join("\n");
            const cache=await bookshelf.db.getBook(id);
            const generation=FileHandler.manualLoadGeneration;
            await FileHandler.handleMultipleFiles([new File([],"empty.txt",{type:"text/plain"})]);
            const after=C.VARS.BOOK_ID;
            const emptyWasNoop=FileHandler.manualLoadGeneration===generation;
            await FileHandler.handleMultipleFiles([new File([],"empty-batch.txt",{type:"text/plain"}),new File(["Good"],"nonempty.txt",{type:"text/plain"})]);
            const names=(await bookshelf.db.getAllBooks()).map(x=>x.displayName || x.name);
            return {ok,text,version:cache.txt_encoding_sample_version,after,emptyWasNoop, names};
        },[...gbkBody]);
        assert.equal(txt.ok,true);
        assert.match(txt.text,/这是一段中文正文/);
        assert.ok(txt.version>=2);
        assert.equal(txt.after,"book:long-copyright");
        assert.equal(txt.emptyWasNoop,true);
        assert.ok(txt.names.includes("nonempty.txt"));
        assert.ok(!txt.names.includes("empty-batch.txt") && !txt.names.includes("empty.txt"));
        console.log("Persistent pre-upgrade EPUB cache and bookmark/position restored to complete paragraph; prior cached GBK decoded; empty TXT rejected without interrupting single/batch imports.");
    } finally {await page.close();}
});
