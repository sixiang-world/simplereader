import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';
const zip=new JSZip();
zip.file('META-INF/container.xml','<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>');
zip.file('OPS/book.opf','<package><metadata><title>Book integrity</title><language>en</language></metadata><manifest><item id="a" href="Text/chapter%201.xhtml" media-type="application/xhtml+xml"/><item id="b" href="Text/chapter2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>');
zip.file('OPS/Text/chapter 1.xhtml','<html xmlns:epub="http://www.idpf.org/2007/ops"><body><p>First paragraph 閱讀</p><h2 id="first">First chapter</h2><p><a href="chapter2.xhtml#second">Next chapter</a><a epub:type="noteref" href="#note">Note</a></p><aside epub:type="footnote" id="note"><p>Footnote body</p></aside></body></html>');
zip.file('OPS/Text/chapter2.xhtml','<html><body><h2 id="second">Second chapter</h2><p>Last paragraph</p></body></html>');
const bytes=[...await zip.generateAsync({type:'uint8array'})];
await withBrowserTest(async({browser,baseURL})=>{
 const page=await browser.newPage();await page.goto(baseURL);await page.waitForFunction(()=>document.querySelector('#dropzone-text')?.classList.contains('dropzone-text-text'));
 const result=await page.evaluate(async bytes=>{
  const C=await import('/client/src/config/index.js');const {FileHandler}=await import('/client/src/modules/file/file-handler.js');const {cbReg}=await import('/shared/core/callback/callback-registry.js');
  let saved;const token=cbReg.add('saveProcessedBook',data=>{saved=structuredClone(data);return data;},{priority:10000});
  try{
   const {settings}=await import('/client/src/modules/settings/settings.js');
   settings.values.t2s_enabled=true;
   settings.applySettings();
   localStorage.setItem('t2s_auto_detect','false');
   await FileHandler.handleEpubFile(new File([Uint8Array.from(bytes)],'integrity.epub',{type:'application/epub+zip'}));
   const key='OPS/Text/chapter2.xhtml#second';const line=C.VARS.FRAGMENT_TO_LINE[key];
   const initial={mapped:line,actual:C.VARS.FILE_CONTENT_CHUNKS.findIndex(l=>l.content.includes('Second chapter')),notes:Object.keys(C.VARS.FOOTNOTE_MAP),ranges:C.VARS.SPINE_RANGES.length,version:saved.epubConverterVersion,expectedVersion:C.CONST_FILE.EPUB_CONVERTER_VERSION};
   const shownSimplified=C.VARS.FILE_CONTENT_CHUNKS.some(l=>l.content.includes('阅读'));
   const storedTraditional=saved.file_content_chunks.some(l=>l.content.includes('閱讀'));
   settings.values.t2s_enabled=false;
   settings.applySettings();
   C.VARS.FOOTNOTE_MAP={wrong:'wrong'};C.VARS.FRAGMENT_TO_LINE={wrong:99};
   await FileHandler.handleProcessedBook(saved);
   const restoredTraditional=C.VARS.FILE_CONTENT_CHUNKS.some(l=>l.content.includes('閱讀'));
   const restored={notes:Object.keys(C.VARS.FOOTNOTE_MAP),mapped:C.VARS.FRAGMENT_TO_LINE[key],ranges:C.VARS.SPINE_RANGES.length};
   const a=FileHandler.handleEpubFile(new File([Uint8Array.from(bytes)],'cancelled.epub'));
   const b=FileHandler.handleEpubFile(new File([Uint8Array.from(bytes)],'latest.epub'));
   const outcomes=await Promise.allSettled([a,b]);
   const current=C.VARS.FILENAME;
   const {bookshelf}=await import('/client/src/modules/bookshelf/bookshelf.js');
   const originalExists=bookshelf.isBookExist;
   const originalGet=bookshelf.db.getBook;
   let releaseLookup;
   bookshelf.isBookExist=(name)=>name==='slow.epub'
    ? new Promise(resolve=>{releaseLookup=resolve;})
    : originalExists.call(bookshelf,name);
   bookshelf.db.getBook=(name)=>name==='slow.epub'
    ? Promise.resolve({...saved,name})
    : originalGet.call(bookshelf.db,name);
   let staleOpen;
   try {
    const slow=bookshelf.openBook('slow.epub');
    if(!releaseLookup) throw new Error('Older bookshelf lookup did not start');
    await FileHandler.handleEpubFile(new File([Uint8Array.from(bytes)],'after-lookup.epub'));
    releaseLookup(true);
    staleOpen={success:await slow,current:C.VARS.FILENAME};
   } finally {
    bookshelf.isBookExist=originalExists;
    bookshelf.db.getBook=originalGet;
   }
   const {getHistoryAndSetChapterTitleActive}=await import('/client/src/utils/helpers/reader.js');
   C.VARS.FILENAME='history-old.txt';C.VARS.BOOK_ID='history-old.txt';localStorage.setItem('history-old.txt','3');
   let release;const history=getHistoryAndSetChapterTitleActive(()=>new Promise(resolve=>{release=resolve;}),false,false);
   C.VARS.FILENAME='history-new.txt';C.VARS.BOOK_ID='history-new.txt';C.VARS.FILE_CONTENT_CHUNKS=[];C.VARS.HISTORY_LINE_NUMBER=77;release(0);await history;
   return {initial,restored,shownSimplified,storedTraditional,restoredTraditional,staleOpen,cancelled:outcomes[0].status,last:outcomes[1].status,current,history:C.VARS.HISTORY_LINE_NUMBER};
  }finally{cbReg.rm(token);}
 },bytes);
 assert.equal(result.initial.mapped,result.initial.actual);assert.equal(result.initial.ranges,2);assert.ok(result.initial.notes.includes('OPS/Text/chapter 1.xhtml#note'));assert.equal(result.initial.version,result.initial.expectedVersion);
 assert.equal(result.restored.mapped,result.initial.mapped);assert.deepEqual(result.restored.notes,result.initial.notes);assert.equal(result.restored.ranges,2);
 assert.deepEqual([result.shownSimplified,result.storedTraditional,result.restoredTraditional],[true,true,true]);
 assert.deepEqual(result.staleOpen,{success:false,current:'after-lookup.epub'});
 assert.equal(result.cancelled,'rejected');assert.equal(result.last,'fulfilled');assert.equal(result.current,'latest.epub');assert.equal(result.history,77);
 await page.close();console.log('EPUB transform/index save/restore, cache switch and cancelled-load isolation passed');
});
