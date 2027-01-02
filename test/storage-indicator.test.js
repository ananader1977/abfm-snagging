'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs');
const app=fs.readFileSync(require.resolve('../public/app.js'),'utf8');
const server=fs.readFileSync(require.resolve('../server.js'),'utf8');
const html=fs.readFileSync(require.resolve('../public/index.html'),'utf8');
const extract=(s,a,b)=>{const start=s.indexOf(a),end=s.indexOf(b,start+a.length);assert.ok(start>=0&&end>start);return s.slice(start,end);};

test('storage endpoint is admin only and does not query storage for unauthorized users',async()=>{
 const chunk=extract(server,"  if(pathname==='/api/database-storage'", "  if(pathname==='/api/financial-summary'");
 let calls=0;
 const ctx=vm.createContext({readDatabaseStorage:async()=>{calls++;return {totalBytes:15_000_000_000};},respondJson:(_,status,data)=>({status,data}),console});
 const route=vm.runInContext('(async(req,res,pathname,identity)=>{'+chunk+'})',ctx);
 for(const role of ['operations','rahati','client']){
   assert.equal((await route({method:'GET'},null,'/api/database-storage',{role})).status,403);
 }
 assert.equal(calls,0);
 const result=await route({method:'GET'},null,'/api/database-storage',{role:'abfm'});
 assert.equal(result.status,200);assert.equal(result.data.totalBytes,15_000_000_000);assert.equal(calls,1);
});

test('only Admin HTML shows storage; client-price PDFs and other logins exclude it',()=>{
 assert.match(html,/id="databaseStorage"/);
 for(const file of ['operations','supplier'])assert.doesNotMatch(fs.readFileSync(require.resolve('../public/'+file+'.html'),'utf8'),/id="databaseStorage"/);
 const css=fs.readFileSync(require.resolve('../public/style.css'),'utf8');
 assert.match(css,/@media print\{\.database-storage-card\{display:none!important\}\}/);
});

test('admin indicator shows used, estimated available, total, warning and marks stale on failure',async()=>{
 const ids=['databaseStorage','databaseStorageRefresh','databaseStorageStatus','databaseStorageFigures','databaseStorageUsed','databaseStorageAvailable','databaseStorageTotal','databaseStorageProgress','databaseStoragePercent'];
 const elements=Object.fromEntries(ids.map(id=>[id,{dataset:{},hidden:id==='databaseStorageFigures',disabled:false}]));
 let fails=false;
 const ctx=vm.createContext({$:id=>elements[id],operationsMode:false,AbortSignal,fetch:async path=>{
   assert.equal(path,'/api/database-storage');
   return {ok:!fails,json:async()=>fails?{error:'Unavailable'}:{usedBytes:12_900_000_000,estimatedAvailableBytes:2_100_000_000,totalBytes:15_000_000_000,percentUsed:86,level:'critical',checkedAt:'2027-01-02T07:00:00Z'}};
 }});
 vm.runInContext(extract(app,'function storageGB','if($(\'databaseStorage\')&&!operationsMode){'),ctx);
 await ctx.loadDatabaseStorage();
 assert.equal(elements.databaseStorageUsed.textContent,'12.90 GB');
 assert.equal(elements.databaseStorageAvailable.textContent,'2.10 GB');
 assert.equal(elements.databaseStorageTotal.textContent,'15.00 GB');
 assert.equal(elements.databaseStoragePercent.textContent,'86.0% used');
 assert.equal(elements.databaseStorageProgress.value,86);
 assert.equal(elements.databaseStorageFigures.hidden,false);
 assert.equal(elements.databaseStorage.dataset.level,'critical');
 assert.match(elements.databaseStorageStatus.textContent,/storage upgrade now/);
 fails=true;await ctx.loadDatabaseStorage();
 assert.match(elements.databaseStorageStatus.textContent,/outdated/);
 assert.equal(elements.databaseStorageRefresh.disabled,false);
});
