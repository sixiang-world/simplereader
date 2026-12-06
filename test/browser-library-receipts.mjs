/** Production UI: receipts are evidence of current originals, and delete results distinguish commit from cleanup. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { withBrowserTest } from './helpers/browser.mjs';

const bookId = (set,index) => set.repeat(31) + index;
async function archive(set,index,{legacy=false}={}) {
    const id=bookId(set,index), text=`Original ${set} volume ${index}.`;
    const zip=new JSZip();
    zip.file('books/'+id,text,{createFolders:false});
    zip.file('manifest.json',JSON.stringify({ format:'simplereader-library',version:2,
        ...(!legacy && {volume:{setId:set.repeat(32),index,total:2}}),
        books:[{id,bookId:id,name:set+index+'.txt',size:Buffer.byteLength(text),
            sha256:createHash('sha256').update(text).digest('hex'),epub:false,eastern:false,progress:{bookmarks:'[]'}}],
    }));
    return {name:set+index+'.zip',mimeType:'application/zip',buffer:await zip.generateAsync({type:'nodebuffer'})};
}
const cards=p=>p.locator('.book[data-book-id]');
const card=(p,id)=>p.locator(`.book[data-book-id="book:${id}"]`);
const notice=(p,re)=>p.locator('.custom-notification-text').getByText(re);
function rawIDs(p) {
    return p.evaluate(()=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('SimpleTextReader');
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
            const db=open.result, r=db.transaction('bookfiles').objectStore('bookfiles').getAllKeys();
            r.onsuccess=()=>{db.close();resolve(r.result);};
            r.onerror=()=>{db.close();reject(r.error);};
        };
    }));
}

await withBrowserTest(async ({browser,productionURL})=>{
    async function visit(p) {
        p.setDefaultTimeout(10000);
        await p.goto(productionURL+'/?ui_language=en&auto_open_last_book=false');
        await p.waitForSelector('#library-backup-controls button',{state:'attached'});
        const log=p.locator('.changelog-popup');if(await log.isVisible()){await p.keyboard.press('Escape');await log.waitFor({state:'hidden'});}
    }
    async function restore(p,file,matcher) {
        await p.locator('#setting-btn').click();await p.locator('#setting-tab-general').click();
        const c=p.waitForEvent('filechooser');await p.locator('#library-backup-controls button').nth(1).click();await(await c).setFiles(file);
        const d=p.locator('.library-backup-dialog');
        await d.getByRole('status').getByText(matcher).waitFor();
        await d.getByRole('button',{name:'Close'}).click();await d.waitFor({state:'detached'});
        await p.locator('#settings-close').click();
    }
    async function del(p,id) {
        await card(p,id).locator('.cover-container').hover();
        await card(p,id).locator('.delete-btn').click();
    }
    const context=await browser.newContext(), a=await context.newPage(), b=await context.newPage();
    await visit(b);
    // A real old status marker never proves that its book is still present.
    await b.evaluate(()=>localStorage.setItem('simplereader:backup-set:'+'a'.repeat(32)+':2:1','1'));
    const a1=await archive('a',1), a2=await archive('a',2), b1=await archive('b',1), b2=await archive('b',2);
    await restore(b,a2,/Restored volumes: 2.*Missing volumes: 1.*verify old receipts: 1/i);
    await restore(b,b1,/Restored volumes: 1.*Missing volumes: 2/i);
    await restore(b,a1,/Restored volumes: 1, 2.*Missing volumes: 0/i);
    await restore(b,b2,/Restored volumes: 1, 2.*Missing volumes: 0/i);
    await cards(b).nth(3).waitFor();
    await del(b,bookId('a',1));await card(b,bookId('a',1)).waitFor({state:'detached'});
    await restore(b,b2,/Skipped 1.*Restored volumes: 1, 2.*Missing volumes: 0/i);
    await restore(b,a2,/Skipped 1.*Restored volumes: 2.*Missing volumes: 1/i);
    await restore(b,a1,/Restored volumes: 1, 2.*Missing volumes: 0/i);
    await b.locator('.booklist-remove-all').click();await b.locator('.custom-popup-confirm-btn').click();
    await cards(b).first().waitFor({state:'detached'});assert.deepEqual(await rawIDs(b),[]);
    await visit(b);
    await restore(b,a2,/Restored volumes: 2.*Missing volumes: 1/i);
    assert.deepEqual(await rawIDs(b),['book:'+bookId('a',2)]);
    await restore(b,a1,/Restored volumes: 1, 2.*Missing volumes: 0/i);
    await restore(b,await archive('c',1,{legacy:true}),/older backup cannot report missing/i);
    assert.equal((await rawIDs(b)).length,3);
    console.log('Receipts: old marker checked conservatively, two interleaved sets stay separate, delete/clear + restart exposes missing volumes, restore resumes');

    await a.addInitScript(() => { window.BroadcastChannel = undefined; });
    await visit(a);await card(a,bookId('a',1)).locator('.cover-container').click();
    await a.locator('#content').getByText('Original a volume 1.',{exact:true}).waitFor();
    await b.evaluate(target=>{
        const post=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(msg,...rest){
            if(msg?.type==='delete' && msg.data.key===target && !window.deleteRejected){
                window.deleteRejected=true;
                queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data:{type:'error',id:msg.data.id,error:'test aborted before commit'}})));
                return;
            }
            return post.call(this,msg,...rest);
        };
    },'book:'+bookId('a',1));
    await del(b,bookId('a',1));await notice(b,/They were not removed/).waitFor();
    assert.equal((await rawIDs(b)).length,3);
    assert.equal(await card(b,bookId('a',1)).count(),1);

    // Disable cross-tab notifications on A in this scenario so the successful
    // block also requires checking the authoritative original, not just a hint.
    await b.evaluate(()=>{
        const set=Storage.prototype.setItem;
        Storage.prototype.setItem=function(key,value){
            if(key.startsWith('simplereader:book:')) throw new DOMException('test storage full','QuotaExceededError');
            return set.call(this,key,value);
        };
    });
    await del(b,bookId('a',1));await notice(b,/Books deleted\. Some reading records/).waitFor();
    await card(b,bookId('a',1)).waitFor({state:'detached'});
    assert.equal((await rawIDs(b)).length,2);
    await a.locator('#reader-bookmarks summary').click();
    await a.locator('#reader-bookmarks').getByRole('button',{name:'Bookmark this position'}).click();
    await a.locator('#reader-bookmarks').getByRole('status').getByText(/Book deleted or replaced/i).waitFor();
    assert.equal(await b.evaluate(k=>localStorage.getItem(k), 'simplereader:book:' + encodeURIComponent('book:'+bookId('a',1)) + ':bookmarks'),null);

    await b.locator('.booklist-remove-all').click();await b.locator('.custom-popup-confirm-btn').click();
    await cards(b).first().waitFor({state:'detached'});assert.deepEqual(await rawIDs(b),[]);
    await visit(b);
    await restore(b,a1,/Added 1/);
    await card(b,bookId('a',1)).locator('.cover-container').click();
    await b.locator('#content').getByText('Original a volume 1.',{exact:true}).waitFor();
    await b.locator('#reader-bookmarks summary').click();
    await b.locator('#reader-bookmarks').getByRole('button',{name:'Bookmark this position'}).click();
    await b.locator('#reader-bookmarks').getByRole('status').getByText('Bookmark added').waitFor();
    await context.close();
    console.log('Deletion: transaction rejection leaves bytes and card, post-commit quota reports cleanup warning and removes card; old tab cannot bookmark and fresh restore can');
});
