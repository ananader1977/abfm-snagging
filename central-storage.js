'use strict';
const {createHash}=require('node:crypto');

const prefix='JAFZADPWDEOL-Q1126-';
const maxAttachment=25*1024*1024;
const maxNewPhoto=250000;
function validateNewPhoto(file,alreadyStored=false){
  if(!alreadyStored&&file.mime.startsWith('image/')&&file.bytes.length>maxNewPhoto)throw new StorageError(413,'New photos must be compressed to 250 KB or less. Refresh the application and select the photo again.');
}
const empty={cases:[],catalog:null,sequence:1199};

class StorageError extends Error {
  constructor(status,message){super(message);this.status=status;}
}

function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
  return JSON.stringify(value);
}
function sameCase(existing,incoming){
  if(existing.step<7&&incoming.step<7)return canonical({...existing,quotationReference:null})===canonical({...incoming,quotationReference:null});
  return canonical(existing)===canonical(incoming);
}
function validateState(state){
  if(!state||!Array.isArray(state.cases)||!(state.catalog===null||Array.isArray(state.catalog))){
    throw new StorageError(400,'Invalid case or BOQ data.');
  }
  const ids=new Set();
  for(const c of state.cases){
    if(!c||typeof c.id!=='string'||!/^SG-[A-Z0-9-]{1,40}$/i.test(c.id)||ids.has(c.id)||
      !Number.isInteger(c.step)||c.step<0||c.step>11||![c.snags,c.bids,c.history].every(Array.isArray)){
      throw new StorageError(400,'Invalid or repeated case record.');
    }
    ids.add(c.id);
  }
  const refs=new Set();
  for(const row of state.catalog||[]){
    if(!row||typeof row.ref!=='string'||!row.ref.trim()||refs.has(row.ref)||
      typeof row.description!=='string'||!row.description.trim()||typeof row.unit!=='string'||
      ![row.budget,row.rate].every(value=>value===null||(Number.isFinite(value)&&value>=0))){
      throw new StorageError(400,'Invalid or repeated BOQ reference.');
    }
    refs.add(row.ref);
  }
}

function reconcileReferences(state,previous){
  const reserved=new Map();
  let sequence=Math.max(1199,previous.sequence||0);
  function reserve(reference,id) {
    if(!reference)return;
    const key=reference.trim().toUpperCase();
    if(!key)return;
    if(reserved.has(key)&&reserved.get(key)!==id)throw new StorageError(409,'Conflicting quotation reference '+reference+'.');
    reserved.set(key,id);
    const number=key.match(/^JAFZADPWDEOL-Q1126-(\d+)(?:-TENANT)?$/)?.[1];
    if(number&&Number.isSafeInteger(Number(number)))sequence=Math.max(sequence,Number(number));
  }
  const original=new Map(previous.cases.map(c=>[c.id,c]));
  const tasks=new Map();
  for(const c of state.cases){
    const existing=original.get(c.id);
    if(existing?.quotationReference)c.quotationReference=existing.quotationReference;
    if(c.step<7&&!existing)c.quotationReference=null;
    for(const ref of [c.quotationReference,c.quotationDetails?.client?.reference,c.quotationDetails?.tenant?.reference]){
      if(ref!=null&&typeof ref!=='string')throw new StorageError(400,'Invalid quotation reference.');
      reserve(ref,c.id);
    }
    for(const task of [c.inspection,c.reinstatement]){
      if(typeof task!=='string'||!task.trim())continue;
      const key=task.trim().toUpperCase();
      if(tasks.has(key)&&tasks.get(key)!==c.id)throw new StorageError(409,'CAFM Task ID is already linked to another case: '+task);
      tasks.set(key,c.id);
    }
  }
  for(const c of state.cases){
    if(!c.quotationReference&&c.step<7){
      c.quotationReference=prefix+(++sequence);
      reserve(c.quotationReference,c.id);
    }
  }
  return {...state,sequence};
}

function storeAttachments(value,files,allowed=null){
  if(Array.isArray(value))return value.map(item=>storeAttachments(item,files,allowed));
  if(value&&typeof value==='object'){
    if(Object.hasOwn(value,'$snaggingAttachment')){
      if(!allowed?.has(value.$snaggingAttachment)||Object.keys(value).length!==1)throw new StorageError(400,'Invalid attachment reference.');
      return {$snaggingAttachment:value.$snaggingAttachment};
    }
    return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,storeAttachments(item,files,allowed)]));
  }
  if(typeof value!=='string'||!value.startsWith('data:'))return value;
  const match=value.match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet);base64,([A-Za-z0-9+/]+={0,2})$/);
  if(!match)throw new StorageError(400,'Unsupported attachment encoding.');
  const bytes=Buffer.from(match[2],'base64');
  if(!bytes.length||bytes.length>maxAttachment)throw new StorageError(413,'Attachment exceeds the storage limit.');
  const digest=createHash('sha256').update(match[1]).update('\0').update(bytes).digest('hex');
  files.set(digest,{mime:match[1],bytes});
  return {$snaggingAttachment:digest};
}

function attachmentIds(value,ids=new Set()){
  if(value&&typeof value==='object'){
    if(value.$snaggingAttachment)ids.add(value.$snaggingAttachment);
    else for(const item of Object.values(value))attachmentIds(item,ids);
  }
  return ids;
}
function restoreAttachments(value,files){
  if(Array.isArray(value))return value.map(item=>restoreAttachments(item,files));
  if(!value||typeof value!=='object')return value;
  if(value.$snaggingAttachment){
    const uri=files.get(value.$snaggingAttachment);
    if(!uri)throw new Error('A stored attachment is missing.');
    return uri;
  }
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,restoreAttachments(item,files)]));
}

async function withTransaction(pool,work){
  const connection=await pool.connect();
  try{
    await connection.query('BEGIN');
    const result=await work(connection);
    await connection.query('COMMIT');
    return result;
  }catch(error){
    await connection.query('ROLLBACK').catch(()=>{});
    throw error;
  }finally{connection.release();}
}

async function hydrate(connection,document){
  const ids=[...attachmentIds(document)];
  if(!ids.length)return document;
  const {rows}=await connection.query('SELECT digest, mime, content FROM snagging_attachment WHERE digest = ANY($1::text[])',[ids]);
  return restoreAttachments(document,new Map(rows.map(row=>[row.digest,'data:'+row.mime+';base64,'+row.content.toString('base64')])));
}

// Media links are scoped to a case and are never accepted as arbitrary URLs.
const mediaPattern=/^\/api\/(case|operations)-attachment\/(SG-[A-Z0-9-]{1,40})\/([a-f0-9]{64})$/i;
function caseMediaLinks(value,caseId,role){
  if(Array.isArray(value))return value.map(item=>caseMediaLinks(item,caseId,role));
  if(!value||typeof value!=='object')return value;
  if(value.$snaggingAttachment)return '/api/'+(role==='operations'?'operations':role==='rahati'?'supplier':'case')+'-attachment/'+encodeURIComponent(caseId)+'/'+value.$snaggingAttachment;
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,caseMediaLinks(item,caseId,role)]));
}
function unpackCaseMedia(value,caseId,original){
  const allowed=attachmentIds(original);
  function walk(item){
    if(Array.isArray(item))return item.map(walk);
    if(item&&typeof item==='object'){
      if(Object.hasOwn(item,'$snaggingAttachment'))throw new StorageError(400,'Raw attachment references are not accepted.');
      return Object.fromEntries(Object.entries(item).map(([key,v])=>[key,walk(v)]));
    }
    const match=typeof item==='string'&&item.match(mediaPattern);
    if(match){
      if(match[2]!==caseId||!allowed.has(match[3]))throw new StorageError(400,'Attachment does not belong to this case.');
      return {$snaggingAttachment:match[3]};
    }
    return item;
  }
  return walk(value);
}
function summarizeCase(c){
  const keys=['id','reference','tenantName','building','site','client','contact','request','quotationReference','inspection','reinstatement','order','ordered','step'];
  return {...Object.fromEntries(keys.filter(k=>typeof c[k]==='string'||typeof c[k]==='number').map(k=>[k,c[k]])),summaryOnly:true,searchTerms:[...(c.snags||[]).flatMap(s=>[s.ref,s.description,s.notes]),...(c.bids||[]).flatMap(b=>[b.reference,b.supplier]),...(c.history||[]).map(h=>h.event)].filter(v=>typeof v==='string').join(' ')};
}
async function caseView(connection,document,revision,caseId,mediaRole){
  const records=document.cases.map(summarizeCase);
  const index=document.cases.findIndex(c=>c.id===caseId);
  if(index!==-1)records[index]=mediaRole?caseMediaLinks(document.cases[index],caseId,mediaRole):await hydrate(connection,document.cases[index]);
  return {revision,state:{cases:records,catalog:document.catalog},caseView:true};
}
async function writeResponse(connection,document,revision,options){
  if(options.response==='none')return {revision};
  if(options.response==='compact')return caseView(connection,document,revision,options.caseId,options.mediaRole);
  return {revision,state:await hydrate(connection,document)};
}

const setupSql = `
CREATE TABLE IF NOT EXISTS snagging_user (
  username text PRIMARY KEY,
  password_digest text NOT NULL,
  role text NOT NULL CHECK (role IN ('abfm','rahati','client')),
  -- Keep role list upgradeable as new internal roles are added.
  supplier text,
  properties jsonb NOT NULL DEFAULT '[]'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS snagging_security_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor text NOT NULL,
  target_user text NOT NULL,
  action text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS snagging_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  document jsonb NOT NULL DEFAULT '{"cases":[],"catalog":null,"sequence":1199}'::jsonb
);
ALTER TABLE snagging_user DROP CONSTRAINT IF EXISTS snagging_user_role_check;
ALTER TABLE snagging_user ADD CONSTRAINT snagging_user_role_check CHECK (role IN ('abfm','rahati','client','operations'));
INSERT INTO snagging_state (singleton) VALUES (true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS snagging_attachment (
  digest text PRIMARY KEY,
  mime text NOT NULL,
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS snagging_audit (
  revision bigint PRIMARY KEY,
  actor text NOT NULL,
  action text NOT NULL,
  changes jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
`;
const {synchronizeBoqPrices}=require('./boq-pricing');
function synchronizeVendorBudgets(state){
  const catalog=new Map((state.catalog||[]).map(line=>[line.ref,line]));
  const affected=new Set(),unmatched=new Set();
  let itemCount=0,unmatchedCount=0;
  for(const c of state.cases||[]){
    for(const snag of c.snags||[]){
      if(snag.source==='Non-BOQ'||String(snag.ref||'').startsWith('NBOQ-'))continue;
      const budget=catalog.get(snag.ref)?.budget;
      if(!Number.isFinite(budget)||budget<0){unmatched.add(snag.ref);unmatchedCount++;continue;}
      if(snag.budget!==budget){snag.budget=budget;itemCount++;affected.add(c.id);}
    }
  }
  return {itemCount,caseIds:[...affected],unmatchedCount,unmatchedRefs:[...unmatched]};
}

class CentralStorage {
  constructor(pool){this.pool=pool;}
  async initialize(){await withTransaction(this.pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock(73374021)');
    await db.query(setupSql);
  });}
  async getCaseView(caseId,knownRevision=null,mediaRole=null){
    if(Number.isSafeInteger(knownRevision)){
      const {rows:[version]}=await this.pool.query('SELECT revision FROM snagging_state WHERE singleton');
      if(Number(version.revision)===knownRevision)return {revision:knownRevision,unchanged:true};
    }
    const {rows:[row]}=await this.pool.query('SELECT revision, document FROM snagging_state WHERE singleton');
    return caseView(this.pool,row.document,Number(row.revision),caseId,mediaRole);
  }
  async getRevision(){
    const {rows:[row]}=await this.pool.query('SELECT revision FROM snagging_state WHERE singleton');
    return Number(row.revision);
  }
  async getPacked(hydrateIds=[]){
    const {rows:[row]}=await this.pool.query('SELECT revision, document FROM snagging_state WHERE singleton');
    if(hydrateIds.length){
      const selected=new Set(hydrateIds);
      row.document.cases=await Promise.all(row.document.cases.map(c=>selected.has(c.id)?hydrate(this.pool,c):c));
    }
    return {revision:Number(row.revision),state:row.document};
  }
  async hydrateProjection(value){return hydrate(this.pool,value);}
  async getAttachment(caseId,digest,metadataOnly=false,project=null){
    const {rows:[row]}=await this.pool.query("SELECT record FROM snagging_state CROSS JOIN LATERAL jsonb_array_elements(document->'cases') AS records(record) WHERE singleton AND record->>'id'=$1",[caseId]);
    const record=row?.record;
    const permitted=record&&(project?project(record):record);
    if(!permitted||!attachmentIds(permitted).has(digest))return null;
    const {rows:[file]}=await this.pool.query(metadataOnly?'SELECT mime FROM snagging_attachment WHERE digest=$1':'SELECT mime, content FROM snagging_attachment WHERE digest=$1',[digest]);
    return file||null;
  }
  async get(knownRevision=null){
    if(Number.isSafeInteger(knownRevision)){
      const {rows:[version]}=await this.pool.query('SELECT revision FROM snagging_state WHERE singleton');
      if(Number(version.revision)===knownRevision)return {revision:knownRevision,unchanged:true};
    }
    const {rows:[row]}=await this.pool.query('SELECT revision, document FROM snagging_state WHERE singleton');
    return {revision:Number(row.revision),state:await hydrate(this.pool,row.document)};
  }
  async deleteCases(expected,caseIds,actor,options={}){
    if(!Number.isSafeInteger(expected)||expected<0)throw new StorageError(400,'A valid revision is required.');
    if(!Array.isArray(caseIds)||!caseIds.length||caseIds.length>100||caseIds.some(id=>typeof id!=='string'||!/^SG-[A-Z0-9-]{1,40}$/i.test(id))||new Set(caseIds).size!==caseIds.length)
      throw new StorageError(400,'Select one or more valid case IDs.');
    return withTransaction(this.pool,async db=>{
      const {rows:[row]}=await db.query('SELECT revision, document FROM snagging_state WHERE singleton FOR UPDATE');
      if(Number(row.revision)!==expected)throw new StorageError(409,'Another device saved changes. Reload the live records, then retry.');
      const current=row.document||empty,ids=new Set(caseIds);
      const removed=current.cases.filter(c=>ids.has(c.id));
      if(removed.length!==ids.size)throw new StorageError(404,'One or more selected cases no longer exist. Reload the live records.');
      const updated={...current,cases:current.cases.filter(c=>!ids.has(c.id))};
      const remainingAttachments=attachmentIds(updated);
      const revision=expected+1;
      await db.query('UPDATE snagging_state SET revision=$1, document=$2::jsonb WHERE singleton',[revision,JSON.stringify(updated)]);
      if(remainingAttachments.size)await db.query('DELETE FROM snagging_attachment WHERE NOT (digest=ANY($1::text[]))',[[...remainingAttachments]]);
      else await db.query('DELETE FROM snagging_attachment');
      await db.query('INSERT INTO snagging_audit(revision,actor,action,changes) VALUES($1,$2,$3,$4::jsonb)',[revision,actor,'delete-cases',JSON.stringify({deletedCaseIds:caseIds})]);
      return {...await writeResponse(db,updated,revision,options),deletedCaseIds:caseIds};
    });
  }
  async synchronizeBoqPrices(){
    return withTransaction(this.pool,async db=>{
      const {rows:[row]}=await db.query('SELECT revision, document FROM snagging_state WHERE singleton FOR UPDATE');
      const updated=structuredClone(row.document||empty),result=synchronizeBoqPrices(updated);
      const revision=Number(row.revision)+(result.caseIds.length?1:0);
      if(result.caseIds.length){
        await db.query('UPDATE snagging_state SET revision=$1, document=$2::jsonb WHERE singleton',[revision,JSON.stringify(updated)]);
        await db.query('INSERT INTO snagging_audit(revision,actor,action,changes) VALUES($1,$2,$3,$4::jsonb)',[revision,'system:approved-boq-price','sync-approved-boq-price',JSON.stringify(result)]);
      }
      return {...result,revision};
    });
  }
  async synchronizeVendorBudgets(){
    return withTransaction(this.pool,async db=>{
      const {rows:[row]}=await db.query('SELECT revision, document FROM snagging_state WHERE singleton FOR UPDATE');
      const updated=structuredClone(row.document||empty);
      const result=synchronizeVendorBudgets(updated);
      const revision=Number(row.revision)+(result.itemCount?1:0);
      if(result.itemCount){
        await db.query('UPDATE snagging_state SET revision=$1, document=$2::jsonb WHERE singleton',[revision,JSON.stringify(updated)]);
        await db.query('INSERT INTO snagging_audit(revision,actor,action,changes) VALUES($1,$2,$3,$4::jsonb)',[revision,'system:approved-vendor-budget','sync-approved-vendor-budget',JSON.stringify(result)]);
      }
      return {...result,revision};
    });
  }
  async migrateBoqReferences(referenceMap,actor='system:boq-reference-migration'){
    return withTransaction(this.pool,async db=>{
      const {rows:[row]}=await db.query('SELECT revision, document FROM snagging_state WHERE singleton FOR UPDATE');
      const current=row.document||empty,updated=structuredClone(current),affected=new Set();
      let itemCount=0,catalogCount=0;
      for(const record of updated.cases||[]){
        for(const snag of record.snags||[]){
          const replacement=referenceMap[snag.ref];
          if(replacement){snag.ref=replacement;affected.add(record.id);itemCount++;}
        }
      }
      for(const line of updated.catalog||[]){
        const replacement=referenceMap[line.ref];
        if(replacement){line.ref=replacement;catalogCount++;}
      }
      if(!itemCount&&!catalogCount)return {revision:Number(row.revision),itemCount,catalogCount,caseIds:[]};
      const revision=Number(row.revision)+1;
      await db.query('UPDATE snagging_state SET revision=$1,document=$2::jsonb WHERE singleton',[revision,JSON.stringify(updated)]);
      await db.query('INSERT INTO snagging_audit(revision,actor,action,changes) VALUES($1,$2,$3,$4::jsonb)',[revision,actor,'boq-reference-migration',JSON.stringify({itemCount,catalogCount,caseIds:[...affected],referenceMap})]);
      return {revision,itemCount,catalogCount,caseIds:[...affected]};
    });
  }
  async write(expected,incoming,actor,mode,options={}){
    if(!Number.isSafeInteger(expected)||expected<0)throw new StorageError(400,'A valid revision is required.');
    validateState(incoming);
    return withTransaction(this.pool,async db=>{
      const {rows:[row]}=await db.query('SELECT revision, document FROM snagging_state WHERE singleton FOR UPDATE');
      if(Number(row.revision)!==expected)throw new StorageError(409,'Another device saved changes. Reload the live records, then retry.');
      const current=row.document||empty;
      const attachments=new Map();
      const storedById=new Map(current.cases.map(c=>[c.id,c]));
      const packed=options.trustedReferences?{
        ...incoming,cases:incoming.cases.map(c=>storeAttachments(c,attachments,attachmentIds(storedById.get(c.id)))),
        catalog:storeAttachments(incoming.catalog,attachments)
      }:storeAttachments(incoming,attachments);
      let candidate;
      if(mode==='migration'){
        const existing=new Map(current.cases.map(c=>[c.id,c]));
        const conflicts=packed.cases.filter(c=>existing.has(c.id)&&!sameCase(existing.get(c.id),c));
        if(conflicts.length)throw new StorageError(409,'Server and browser copies differ for '+conflicts.map(c=>c.id).join(', ')+'. Local data remains intact.');
        if(current.catalog&&packed.catalog&&canonical(current.catalog)!==canonical(packed.catalog)){
          throw new StorageError(409,'The server already holds a different BOQ. No data was changed.');
        }
        candidate={cases:[...current.cases,...packed.cases.filter(c=>!existing.has(c.id))],catalog:current.catalog??packed.catalog};
      }else{
        const incomingIds=new Set(packed.cases.map(c=>c.id));
        if(current.cases.some(c=>!incomingIds.has(c.id))||current.catalog&&!packed.catalog){
          throw new StorageError(409,'This save would remove existing production data.');
        }
        candidate={cases:packed.cases,catalog:packed.catalog};
      }
      synchronizeVendorBudgets(candidate);
      synchronizeBoqPrices(candidate);
      const updated=reconcileReferences(candidate,current);
      const ids=attachmentIds(updated);
      for(const [digest,file] of attachments){
        if(!ids.has(digest))continue;
        if(file.mime.startsWith('image/')&&file.bytes.length>maxNewPhoto){
          // Previously stored photos remain valid; do not rewrite historical evidence.
          const existing=await db.query('SELECT 1 FROM snagging_attachment WHERE digest=$1',[digest]);
          validateNewPhoto(file,existing.rows.length>0);
        }
        await db.query('INSERT INTO snagging_attachment(digest,mime,content) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[digest,file.mime,file.bytes]);
      }
      const prior=new Map(current.cases.map(c=>[c.id,canonical(c)]));
      const changed=updated.cases.filter(c=>prior.get(c.id)!==canonical(c)).map(c=>c.id);
      const catalogChanged=canonical(current.catalog)!==canonical(updated.catalog);
      if(!changed.length&&!catalogChanged)return writeResponse(db,current,expected,options);
      const revision=expected+1;
      // The singleton document format is retained for compatibility. Ordinary edits update only
      // the selected case path rather than sending the entire document back to PostgreSQL.
      const index=changed.length===1?updated.cases.findIndex(c=>c.id===changed[0]):-1;
      const sameOrder=updated.cases.length===current.cases.length&&updated.cases.every((c,i)=>c.id===current.cases[i].id);
      if(options.trustedReferences&&!catalogChanged&&sameOrder&&index>=0){
        await db.query("UPDATE snagging_state SET revision=$1, document=jsonb_set(jsonb_set(document,ARRAY['cases',$2::text],$3::jsonb),'{sequence}',to_jsonb($4::bigint),true) WHERE singleton",[revision,String(index),JSON.stringify(updated.cases[index]),updated.sequence]);
      }else{
        await db.query('UPDATE snagging_state SET revision=$1, document=$2::jsonb WHERE singleton',[revision,JSON.stringify(updated)]);
      }
      await db.query('INSERT INTO snagging_audit(revision,actor,action,changes) VALUES($1,$2,$3,$4::jsonb)',[revision,actor,mode,JSON.stringify({caseIds:changed,catalogChanged})]);
      return writeResponse(db,updated,revision,options);
    });
  }
}

function committedInspection(payload,state){
  if(!Array.isArray(payload.changed)||payload.changed.length!==1)return null;
  const item=payload.changed[0],operationId=item?.appendInspection?.activity?.operationId;
  if(typeof operationId!=='string'||!(/^[a-f0-9-]{36}$/i.test(operationId)))return null;
  const record=state.cases.find(c=>c.id===item.id);
  return record?.history?.some(h=>h.operationId===operationId)?record.id:null;
}
module.exports={committedInspection,caseMediaLinks,unpackCaseMedia,summarizeCase,CentralStorage,StorageError,validateState,reconcileReferences,storeAttachments,restoreAttachments,synchronizeVendorBudgets,validateNewPhoto};

