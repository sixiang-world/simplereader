import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';
const target = 'book:'+'1'.repeat(32);
const book = `.book[data-book-id="${target}"]`;
const key = 'simplereader:book:'+encodeURIComponent(target)+':bookmarks';
const text = 'Two-tab original paragraph.';
const dialog = p => p.locator('.library-backup-dialog');
const status = p => dialog(p).getByRole('status');
const openSettings = async p => {
    await p.locator('#setting-btn').click();
    await p.locator('#setting-tab-general').click();
};
const close = async p => {
    await dialog(p).locator('button').first().click();
    await dialog(p).waitFor({state:'detached'});
    await p.locator('#settings-close').click();
};
const show = async (p,msg) => status(p).getByText(msg).waitFor();
async function legacy(body = text, second = false) {
    const zip = new JSZip();
    const books = Array.from({length:second ? 2 : 1}, (_,i) => {
        const id = String(i+3).repeat(32);
        zip.file('books/'+id,body,{createFolders:false});
        return {id,bookId:String(i+1).repeat(32),name:i ? 'second.txt' : 'same.txt',size:Buffer.byteLength(body),
            sha256:createHash('sha256').update(body).digest('hex'),epub:false,eastern:false,progress:{bookmarks:'[]'}};
    });
    zip.file('manifest.json',JSON.stringify({ format:'simplereader-library',version:2,books }));
    return {name:'legacy.zip',mimeType:'application/zip',buffer:await zip.generateAsync({type:'nodebuffer'})};
}
async function restore(p,file,msg) {
    await openSettings(p);
    const c=p.waitForEvent('filechooser'); await p.locator('#library-backup-controls button').nth(1).click();
    await (await c).setFiles(file);
    await dialog(p).waitFor();
    if (msg) { await show(p,msg); await close(p); }
}
async function remove(p) {
    await p.locator(book+' .cover-container').hover(); await p.locator(book+' .delete-btn').click();
    await p.locator(book).waitFor({state:'detached'});
}
const readBooks = p => p.evaluate(() => new Promise((resolve,reject) => {
    const req=indexedDB.open('SimpleTextReader');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
        const db=req.result, r=db.transaction('bookfiles').objectStore('bookfiles').getAll();
        r.onerror=()=>{db.close();reject(r.error);};
        r.onsuccess=()=>{db.close();Promise.all(r.result.map(async row=>[row.name,await row.data.text()])).then(resolve,reject);};
    };
}));
await withBrowserTest(async ({browser,productionURL}) => {
    async function visit(p) {
        await p.goto(productionURL+'/?ui_language=en&auto_open_last_book=false');
        await p.waitForSelector('#library-backup-controls button',{state:'attached'});
        const c=p.locator('.changelog-popup');
        if (await c.isVisible()) {await p.keyboard.press('Escape');await c.waitFor({state:'hidden'});}
    }
    const same = await browser.newContext();
    const a = await same.newPage(), b=await same.newPage();
    await a.addInitScript(id=>{
        const post=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(msg,...rest){
            if (window.holdCache && msg.type==='putMany' && msg.data.records?.some(x=>x.storeName==='bookfiles' && x.data.name===id && x.data.processed===true)) {
                const response=e=>{if(e.data.id===msg.data.id){this.removeEventListener('message',response);window.cacheDone=true;}};
                this.addEventListener('message',response);
                window.releaseCache=()=>post.call(this,msg,...rest);window.holdCache=false;return;
            }
            return post.call(this,msg,...rest);
        };
    },target);
    await visit(a);await restore(a,await legacy(),/older backup cannot report missing/i);await visit(b);
    for(const replacement of [false,true]){
        await a.evaluate(()=>{window.holdCache=true;window.releaseCache=null;window.cacheDone=false;});
        await a.locator(book+' .cover-container').click({modifiers:['Alt']});
        await a.waitForFunction(()=>Boolean(window.releaseCache));
        await remove(b);
        assert.deepEqual(await readBooks(b),[]);
        if (replacement) await restore(b,await legacy('Replacement bytes.'),/Added 1/);
        await a.evaluate(()=>window.releaseCache());await a.waitForFunction(()=>window.cacheDone);
        assert.deepEqual(await readBooks(b),replacement ? [[target,'Replacement bytes.']] : []);
        if (!replacement) await restore(b,await legacy(),/Added 1/);
        await visit(a);
    }
    await a.locator(book+' .cover-container').click();
    await a.locator('#content').getByText('Replacement bytes.',{exact:true}).waitFor();
    await remove(b);
    await a.locator('#reader-bookmarks summary').click();
    await a.locator('#reader-bookmarks').getByRole('button',{name:'Bookmark this position'}).click();
    assert.equal(await b.evaluate(k=>localStorage.getItem(k),key),'');
    assert.ok(!(await a.locator('#reader-bookmarks').getByRole('status').innerText()).includes('Bookmark added'));
    await b.evaluate(k=>localStorage.setItem(k,'[{"title":"stale"}]'),key);
    await restore(b,await legacy(),/Added 1/);
    assert.equal(await b.evaluate(k=>localStorage.getItem(k),key),'[]');
    await same.close();
    console.log('Shared tabs: derived output cannot restore a deleted original or override a replacement, stale progress refused');

    const restoreContext = await browser.newContext(), dest=await restoreContext.newPage();
    for(const action of ['click','Escape']){
        await visit(dest);
        await dest.evaluate(()=>{const read=File.prototype.arrayBuffer;File.prototype.arrayBuffer=async function(){
            if(this.name==='legacy.zip')await new Promise(r=>{window.releaseRead=r});return read.call(this);
        };});
        await restore(dest,await legacy());await dest.waitForFunction(()=>Boolean(window.releaseRead));
        if(action==='click')await dialog(dest).getByRole('button',{name:'Cancel restore'}).click();
        else await dest.keyboard.press('Escape');
        await show(dest,/Stopping restore/);await dest.evaluate(()=>window.releaseRead());
        await show(dest,/Restore stopped.*Added 0/i);assert.deepEqual(await readBooks(dest),[]);
        await close(dest);
    }
    await visit(dest);
    await dest.evaluate(()=>{const post=Worker.prototype.postMessage;Worker.prototype.postMessage=function(msg,...rest){
        if(msg?.type==='putMany'&&msg.data.insertBackup&&!window.releaseRestoreWrite){window.releaseRestoreWrite=()=>post.call(this,msg,...rest);return;}
        return post.call(this,msg,...rest);
    };});
    await restore(dest,await legacy(text,true));await dest.waitForFunction(()=>Boolean(window.releaseRestoreWrite));
    await dialog(dest).getByRole('button',{name:'Cancel restore'}).click();
    await dest.evaluate(()=>window.releaseRestoreWrite());await show(dest,/Restore stopped.*Added 1/i);
    assert.deepEqual(await readBooks(dest),[[target,text]]);await close(dest);
    await restore(dest,await legacy(text,true),/Added 1.*Skipped 1/);
    assert.equal((await readBooks(dest)).length,2);
    await restoreContext.close();
    console.log('Restore cancel: close button/Escape report zero before writes; one in-flight write counted; retry adds missing original');

    const exportContext=await browser.newContext(), source=await exportContext.newPage(); await visit(source);
    await source.evaluate(()=>new Promise((resolve,reject)=>{
        const req=indexedDB.open('SimpleTextReader');req.onerror=()=>reject(req.error);
        req.onsuccess=()=>{
            const db=req.result, tx=db.transaction('bookfiles','readwrite'), store=tx.objectStore('bookfiles');
            tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>{db.close();reject(tx.error);};
            for(let i=0;i<257;i++){const displayName='Volume-'+i+'.txt';
                store.put({name:'book:'+i.toString(16).padStart(32,'0'),displayName,data:new File(['Book '+i],displayName,{type:'text/plain'}),is_epub:false,isEastern:false,isFromLocal:true,processed:false});}
        };
    }));
    await source.evaluate(()=>{const read=File.prototype.arrayBuffer;File.prototype.arrayBuffer=async function(){
        if(this.name===window.pauseExport) await new Promise(r=>{window.releaseExport=r});
        return read.call(this);
    };});
    const start=async()=>{await openSettings(source);await source.locator('#library-backup-controls button').first().click();};
    const next=()=>dialog(source).getByRole('button',{name:'Prepare next volume'}).click();
    let issued=0;
    source.on('download',()=>{issued++;});
    await source.evaluate(()=>{window.pauseExport='Volume-0.txt';});await start();
    await source.waitForFunction(()=>Boolean(window.releaseExport));await source.keyboard.press('Escape');
    await show(source,/Stopping export.*requested for download: 0/i);
    await source.evaluate(()=>{window.pauseExport=null;window.releaseExport();window.releaseExport=null;});
    await show(source,/Export stopped.*requested for download: 0/i);assert.equal(issued,0);await close(source);
    await start();let dl=source.waitForEvent('download');await dialog(source).locator('a[download]').click();assert.equal(await (await dl).failure(),null);
    await source.evaluate(()=>{window.pauseExport='Volume-256.txt';});await next();
    await source.waitForFunction(()=>Boolean(window.releaseExport));await dialog(source).getByRole('button',{name:'Cancel export'}).click();
    await show(source,/Stopping export.*requested for download: 1\/2/i);
    await source.evaluate(()=>{window.pauseExport=null;window.releaseExport();window.releaseExport=null;});
    await show(source,/Export stopped.*requested for download: 1\/2/i);assert.equal(issued,1);await close(source);
    await start();
    const files=[], manifests=[];
    for(let index=1;index<=2;index++){
        dl=source.waitForEvent('download');await dialog(source).locator('a[download]').click();const d=await dl;
        const buffer=await readFile(await d.path());const zip=await JSZip.loadAsync(buffer);
        files.push({name:d.suggestedFilename(),mimeType:'application/zip',buffer});
        manifests.push(JSON.parse(await zip.file('manifest.json').async('string')));
        if(index===1)await next();
    }
    assert.deepEqual(manifests.map(x=>[x.volume.index,x.volume.total,x.books.length]),[[1,2,256],[2,2,1]]);
    assert.equal(manifests[0].volume.setId,manifests[1].volume.setId);
    await exportContext.close();
    const importContext=await browser.newContext(), receiver=await importContext.newPage();await visit(receiver);
    await restore(receiver,files[1],/Restored volumes: 2.*Missing volumes: 1/);
    assert.equal((await readBooks(receiver)).length,1);
    await receiver.reload();await restore(receiver,files[0],/Restored volumes: 1, 2.*Missing volumes: 0/);
    assert.equal((await readBooks(receiver)).length,257);
    await importContext.close();
    console.log('Export cancel: issued 0 or 1/2 accurately; 257 originals export/recover over two volumes including a reload between uploads');
});
