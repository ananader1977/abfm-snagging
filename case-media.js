'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const {StorageError}=require('./central-storage');
const cache=new Map(), cacheLimit=8*1024*1024;
let cacheBytes=0,active=0;
const queue=[];
function cachePut(key,bytes){
  if(cache.has(key)){cacheBytes-=cache.get(key).length;cache.delete(key);}
  cache.set(key,bytes);cacheBytes+=bytes.length;
  while(cacheBytes>cacheLimit){const first=cache.keys().next().value;cacheBytes-=cache.get(first).length;cache.delete(first);}
}
function createThumbnail(content){
  return new Promise((resolve,reject)=>{
    const child=spawn('python3',[path.join(__dirname,'case-thumbnail.py')],{stdio:['pipe','pipe','ignore'],timeout:15000});
    const chunks=[];let length=0;
    child.stdout.on('data',chunk=>{length+=chunk.length;if(length>100000)child.kill();else chunks.push(chunk);});
    child.stdin.on('error',()=>{});
    child.once('error',reject);
    child.once('close',code=>code===0&&length>0&&length<=100000?resolve(Buffer.concat(chunks)):reject(new Error('Thumbnail unavailable')));
    child.stdin.end(content);
  });
}
function runNext(){
  if(active>=1||!queue.length)return;
  const task=queue.shift();active++;
  Promise.resolve().then(task.work).then(task.resolve,task.reject).finally(()=>{active--;runNext();});
}
function queued(work){
  if(queue.length>=80)throw new StorageError(503,'Photo previews are busy. Retry shortly.');
  return new Promise((resolve,reject)=>{queue.push({work,resolve,reject});runNext();});
}
async function serveAttachment(storage,res,caseId,digest,preview){
  // Validate case membership on every request, even when a thumbnail is cached.
  if(preview){
    const bytes=await queued(async()=>{
      const cached=cache.get(digest);
      const file=await storage.getAttachment(caseId,digest,Boolean(cached));
      if(!file||!file.mime.startsWith('image/'))throw new StorageError(404,'Photo not found.');
      if(cached){cache.delete(digest);cache.set(digest,cached);return cached;}
      const result=await createThumbnail(file.content);
      cachePut(digest,result);return result;
    });
    res.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':bytes.length,'Cache-Control':'private, no-store'});
    return res.end(bytes);
  }
  const file=await storage.getAttachment(caseId,digest);
  if(!file)throw new StorageError(404,'Attachment not found.');
  res.writeHead(200,{'Content-Type':file.mime,'Content-Length':file.content.length,'Cache-Control':'private, no-store',
    ...(!file.mime.startsWith('image/')?{'Content-Disposition':'attachment'}:{})});
  return res.end(file.content);
}
module.exports={serveAttachment,createThumbnail};
