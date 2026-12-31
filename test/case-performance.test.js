'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {CentralStorage,storeAttachments,caseMediaLinks,unpackCaseMedia,committedInspection}=require('../central-storage');
const {createThumbnail}=require('../case-media');
const {spawnSync}=require('node:child_process');
const photo='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWQAAAABJRU5ErkJggg==';
const makeCase=(id)=>({id,step:1,site:'Synthetic',snags:[{ref:'NBOQ-001',description:'Synthetic',source:'Non-BOQ',qty:1,before:photo}],bids:[],history:[]});
test('media links round-trip to per-case attachment references without binary reads',()=>{
  const files=new Map(),packed=storeAttachments(makeCase('SG-A'),files);
  const links=caseMediaLinks(packed,'SG-A','operations');
  assert.match(links.snags[0].before,/^\/api\/operations-attachment\/SG-A\/[a-f0-9]{64}$/);
  assert.deepEqual(unpackCaseMedia(links,'SG-A',packed),packed);
  assert.throws(()=>unpackCaseMedia(links,'SG-B',packed),/does not belong/);
  assert.throws(()=>unpackCaseMedia(packed,'SG-A',packed),/Raw attachment/);
  const preserved=new Map();
  assert.deepEqual(storeAttachments(packed,preserved,new Set(files.keys())),packed);
  assert.equal(preserved.size,0);
});
test('operation ID detects a previously committed inspection retry without changing other cases',()=>{
  const operationId='1057b0bb-19d1-4b0f-8499-5d2056045550';
  const state={cases:[{...makeCase('SG-A'),history:[{operationId}]},makeCase('SG-B')]};
  const payload={changed:[{id:'SG-A',appendInspection:{activity:{operationId}}}]};
  assert.equal(committedInspection(payload,state),'SG-A');
  assert.equal(committedInspection({...payload,changed:[{...payload.changed[0],id:'SG-B'}]},state),null);
  assert.equal(committedInspection({changed:[{id:'SG-A'}]},state),null);
});
test('preview is a real smaller JPEG and does not modify the input',async()=>{
  const result=spawnSync('python3',['-c',`import pathlib,sys,io
sys.path.insert(0,str(pathlib.Path.cwd()/".rfq-python"))
from PIL import Image
image=Image.effect_noise((1200,900),48).convert("RGB")
buffer=io.BytesIO();image.save(buffer,format="JPEG",quality=92);sys.stdout.buffer.write(buffer.getvalue())`],{maxBuffer:4000000});
  assert.equal(result.status,0,result.stderr.toString());
  const source=result.stdout,copy=Buffer.from(source);
  const preview=await createThumbnail(source);
  assert.deepEqual(source,copy);
  assert.equal(preview.readUInt16BE(0),0xffd8);
  assert.ok(preview.length<source.length/5);
  const size=spawnSync('python3',['-c',`import sys,io,pathlib
sys.path.insert(0,str(pathlib.Path.cwd()/".rfq-python"))
from PIL import Image
image=Image.open(io.BytesIO(sys.stdin.buffer.read()));print(*image.size)`],{input:preview,encoding:'utf8'});
  assert.equal(size.stdout.trim(),'320 240');
});
test('compact case selection retrieves metadata only; legacy response still hydrates requested files',async()=>{
  const files=new Map(),record=storeAttachments(makeCase('SG-A'),files),unrelated=storeAttachments(makeCase('SG-B'),files);
  let binaryQueries=0;
  const pool={query:async(sql,args)=>{
    if(sql.includes('FROM snagging_state'))return {rows:[{revision:7,document:{cases:[record,unrelated],catalog:null}}]};
    if(sql.includes('FROM snagging_attachment')){binaryQueries++;return {rows:args[0].map(digest=>({digest,mime:files.get(digest).mime,content:files.get(digest).bytes}))};}
    throw Error(sql);
  }};
  const storage=new CentralStorage(pool),view=await storage.getCaseView('SG-A',null,'abfm');
  assert.equal(view.caseView,true);
  assert.equal(view.state.cases[1].summaryOnly,true);
  assert.ok(!view.state.cases[1].snags);
  assert.match(view.state.cases[0].snags[0].before,/^\/api\/case-attachment\//);
  assert.equal(binaryQueries,0);
  const legacy=await storage.getCaseView('SG-A');
  assert.equal(legacy.state.cases[0].snags[0].before,photo);
  assert.equal(binaryQueries,1);
});
test('single-case compact write updates one JSONB path and never queries existing binary files',async()=>{
  const files=new Map(),packed=storeAttachments({
    cases:[{...makeCase('SG-A'),quotationReference:'JAFZADPWDEOL-Q1126-1200'},{...makeCase('SG-B'),quotationReference:'JAFZADPWDEOL-Q1126-1201'}],
    catalog:null,sequence:1201
  },files);
  const queries=[];
  const query=async(sql,args)=>{
    queries.push([sql,args]);
    if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK')return {rows:[]};
    if(sql.includes('SELECT revision, document'))return {rows:[{revision:7,document:structuredClone(packed)}]};
    if(sql.includes('jsonb_set')||sql.includes('INSERT INTO snagging_audit'))return {rows:[]};
    throw Error('Unexpected query: '+sql);
  };
  const storage=new CentralStorage({query,connect:async()=>({query,release(){}})});
  const incoming=structuredClone(packed);
  incoming.cases[0].snags[0].qty=2;
  const response=await storage.write(7,incoming,'test','save',{trustedReferences:true,response:'compact',caseId:'SG-A',mediaRole:'abfm'});
  assert.equal(response.revision,8);
  assert.equal(response.state.cases[0].snags[0].qty,2);
  assert.equal(response.state.cases[1].summaryOnly,true);
  const update=queries.find(([sql])=>sql.includes('jsonb_set'));
  assert.ok(update);
  assert.equal(update[1][1],'0');
  assert.equal(JSON.parse(update[1][2]).id,'SG-A');
  assert.ok(!queries.some(([sql])=>sql.includes('snagging_attachment')));
});

test('supplier media links expose only authorized projected attachments with no binary hydration',async()=>{
 const {assignedRecords}=require('../central-accounts');
 const identity={role:'rahati',supplier:'Rahati Bayti'};
 const files=new Map();
 const record=storeAttachments({...makeCase('SG-A'),step:3,rfq:{instructions:'Review'},
   snags:[{...makeCase('SG-A').snags[0],after:'data:image/jpeg;base64,YWJj'}],
   bids:[{supplier:'Other supplier',manualAttachment:{data:'data:application/pdf;base64,JVBERi0='}}],
 },files);
 const project=record=>assignedRecords({cases:[record]},identity)[0];
 const links=caseMediaLinks(project(record),'SG-A','rahati');
 const visible=record.snags[0].before.$snaggingAttachment,hidden=record.snags[0].after.$snaggingAttachment;
 const other=record.bids[0].manualAttachment.data.$snaggingAttachment;
 assert.match(links.items[0].before,/^\/api\/supplier-attachment\/SG-A\/[a-f0-9]{64}$/);
 assert.equal(links.items[0].after,undefined);
 assert.deepEqual(links.quotations,[]);
 let binaryReads=0,recordToReturn=record;
 const storage=new CentralStorage({query:async(sql,args)=>{
   if(sql.includes('FROM snagging_state'))return {rows:[{record:recordToReturn}]};
   if(sql.includes('FROM snagging_attachment')){binaryReads++;return {rows:[{mime:files.get(args[0]).mime,content:files.get(args[0]).bytes}]};}
   throw Error(sql);
 }});
 assert.equal(await storage.getAttachment('SG-A',hidden,false,project),null);
 assert.equal(await storage.getAttachment('SG-A',other,false,project),null);
 assert.equal(binaryReads,0);
 assert.equal((await storage.getAttachment('SG-A',visible,false,project)).mime,'image/png');
 assert.equal(binaryReads,1);
 recordToReturn={...record,step:0};
 assert.equal(await storage.getAttachment('SG-A',visible,false,project),null);
 assert.equal(binaryReads,1);
});
test('large supplier case uses small references instead of embedding original photos and quotations',()=>{
 const {assignedRecords}=require('../central-accounts');
 const photo='data:image/jpeg;base64,'+Buffer.alloc(150000,42).toString('base64');
 const document='data:application/pdf;base64,'+Buffer.alloc(1000000,11).toString('base64');
 const record={...makeCase('SG-A'),step:4,rfq:{},snags:Array.from({length:108},(_,i)=>({ref:'NBOQ-'+i,qty:1,before:photo})),bids:[{supplier:'Rahati Bayti',reference:'R',manualAttachment:{name:'quote.pdf',data:document}}]};
 const identity={role:'rahati',supplier:'Rahati Bayti'},project=c=>assignedRecords({cases:[c]},identity)[0];
 const packed=storeAttachments(record,new Map());
 const linked=caseMediaLinks(project(packed),'SG-A','rahati');
 assert.ok(JSON.stringify(linked).length<50000);
 assert.ok(JSON.stringify(project(record)).length>22000000);
 assert.match(linked.quotations[0].manualAttachment.data,/^\/api\/supplier-attachment\//);
});
