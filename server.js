'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual}=require('node:util');
const appIcons = require('./pwa-icons');
const {Pool}=require('pg');
const {CentralStorage,StorageError,unpackCaseMedia,committedInspection,caseMediaLinks}=require('./central-storage');
const {assignedRecords,supplierCaseSummary,passwordDigest,verifyPassword}=require('./central-accounts');
const {applySupplierAction,supplierNoticeTarget,reviewBoqCorrection}=require('./supplier-workflow');
const {financialSummary}=require('./financial-summary');
const {createDatabaseStorageMonitor}=require('./database-storage-status');
if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is required for centralized storage.');
const staging=process.env.SNAGGING_STAGE==='true';
const testSchema=process.env.SNAGGING_TEST_SCHEMA;
if(testSchema&&(!staging||!/^snagging_test_[a-f0-9]{16}$/.test(testSchema)))throw new Error('Invalid isolated staging schema.');
const schema=testSchema||'snagging_stage';
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:5,connectionTimeoutMillis:5000,statement_timeout:30000,
  ...(staging?{options:'-c search_path='+schema}:{})});
const storage=new CentralStorage(pool);
const readDatabaseStorage=createDatabaseStorageMonitor(pool,{capacityGB:process.env.DATABASE_STORAGE_GB??15});
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const tls=require('node:tls');
const smtpUser=process.env.SMTP_USER||'ananader1@gmail.com';
const smtpPass=process.env.SMTP_PASS;
const smtpHost=process.env.SMTP_HOST||'smtp.gmail.com';
const smtpPort=Number(process.env.SMTP_PORT||465);
const defaultRahatiEmail=process.env.RAHATI_EMAIL||'';
const defaultEngineerEmails=(process.env.ENGINEER_EMAILS||'').split(',').map(value=>value.trim()).filter(validEmail);
function cleanHeader(value){return String(value||'').replace(/[\r\n]+/g,' ').trim().slice(0,500);}
function validEmail(value){return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(value||''));}
let notificationSettingsReady;
async function ensureNotificationSettings(){
  if(!notificationSettingsReady)notificationSettingsReady=(async()=>{
    await pool.query(`CREATE TABLE IF NOT EXISTS snagging_notification_settings (
      id smallint PRIMARY KEY CHECK (id=1),
      rahati_email text NOT NULL,
      engineer_emails text[] NOT NULL DEFAULT '{}',
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`ALTER TABLE snagging_notification_settings ADD COLUMN IF NOT EXISTS operations_email text`);
    await pool.query(`INSERT INTO snagging_notification_settings(id,rahati_email,engineer_emails,updated_by)
      VALUES(1,$1,$2,'system') ON CONFLICT(id) DO NOTHING`,[defaultRahatiEmail,defaultEngineerEmails]);
  })();
  try{await notificationSettingsReady;}
  catch(error){notificationSettingsReady=null;throw error;}
}
async function getNotificationSettings(){
  await ensureNotificationSettings();
  const {rows:[settings]}=await pool.query('SELECT rahati_email,engineer_emails,operations_email,updated_by,updated_at FROM snagging_notification_settings WHERE id=1');
  return {operationsEmail:settings.operations_email??process.env.OPERATIONS_EMAIL??'',rahatiEmail:settings.rahati_email,engineerEmails:settings.engineer_emails||[],updatedBy:settings.updated_by,updatedAt:settings.updated_at};
}
async function sendSmtpMail(to,subject,body){
  if(!smtpPass)throw new Error('SMTP_PASS is not configured');
  if(!validEmail(smtpUser)||!validEmail(to))throw new Error('SMTP sender or recipient address is invalid');
  const from=process.env.SMTP_FROM||smtpUser;
  if(!validEmail(from))throw new Error('SMTP_FROM address is invalid');
  const socket=tls.connect({host:smtpHost,port:smtpPort,servername:smtpHost,rejectUnauthorized:true});
  socket.setTimeout(20000,()=>socket.destroy(new Error('SMTP connection timed out')));
  const iterator=socket[Symbol.asyncIterator]();
  let buffer='';
  async function line(){
    while(!buffer.includes('\r\n')){
      const item=await iterator.next();
      if(item.done)throw new Error('SMTP server closed the connection');
      buffer+=item.value.toString('utf8');
    }
    const end=buffer.indexOf('\r\n'),value=buffer.slice(0,end);
    buffer=buffer.slice(end+2);
    return value;
  }
  async function response(){
    const lines=[];
    while(true){
      const value=await line();lines.push(value);
      if(/^\d{3} /.test(value))break;
    }
    const last=lines.at(-1),code=Number(last.slice(0,3));
    return {code,text:lines.join(' ')};
  }
  async function command(value,allowed){
    socket.write(value+'\r\n');
    const result=await response();
    if(!allowed.includes(result.code))throw new Error('SMTP '+result.code+' '+result.text);
    return result;
  }
  try{
    await new Promise((resolve,reject)=>{socket.once('secureConnect',resolve);socket.once('error',reject);});
    const greeting=await response();if(greeting.code!==220)throw new Error('SMTP server rejected connection');
    await command('EHLO abfm-snagging',[250]);
    await command('AUTH PLAIN '+Buffer.from('\0'+smtpUser+'\0'+smtpPass).toString('base64'),[235]);
    await command('MAIL FROM:<'+from+'>',[250]);
    await command('RCPT TO:<'+to+'>',[250,251]);
    await command('DATA',[354]);
    const encodedBody=Buffer.from(String(body).replace(/\r?\n/g,'\r\n'),'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n')||'';
    const encodedSubject='=?UTF-8?B?'+Buffer.from(cleanHeader(subject),'utf8').toString('base64')+'?=';
    const message=[
      'From: ABFM Snagging <'+from+'>','To: <'+to+'>','Subject: '+encodedSubject,
      'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64','',''+encodedBody,''
    ].join('\r\n').replace(/\r?\n\./g,'\r\n..');
    socket.write(message+'\r\n.\r\n');
    const accepted=await response();if(accepted.code!==250)throw new Error('SMTP did not accept the message');
    await command('QUIT',[221]);
  }finally{socket.end();}
}
async function workflowEmails(previousState,nextState){
  const settings=await getNotificationSettings();
  const previous=new Map((previousState?.cases||[]).map(record=>[record.id,record]));
  const queued=[];
  for(const record of nextState?.cases||[]){
    const old=previous.get(record.id);
    const proposal=record.boqCorrection;
    if(proposal?.status==='pending'&&!isDeepStrictEqual(old?.boqCorrection,proposal)){
      const id=cleanHeader(record.id);
      const base=(process.env.APP_BASE_URL||'https://abfm-snagging.onrender.com').replace(/\/$/,'');
      const body=['Rahati Bayti has requested a BOQ change. Please review it in Operations and approve or reject it.',
        'Snagging reference: '+id,record.site&&'Site: '+record.site,
        proposal.original?.ref&&'Original BOQ item: '+proposal.original.ref,
        proposal.replacement&&'Proposed BOQ item: '+proposal.replacement.ref+' — '+proposal.replacement.description,
        proposal.qty!=null&&'Proposed quantity: '+proposal.qty+' '+(proposal.replacement?.unit||''),
        proposal.reason&&'Reason: '+proposal.reason,
        'Review in Operations: '+base+'/operations#case='+encodeURIComponent(record.id)].filter(Boolean).join('\n');
      const addresses=[...new Set(String(settings.operationsEmail||'').split(',').map(address=>address.trim().toLowerCase()).filter(Boolean))];
      for(const to of addresses.length?addresses:[''])queued.push({event:'boq-approval-requested',to,subject:'BOQ change awaiting Operations approval · '+id,body,reference:id});
    }
    const newBids=(record.bids||[]).slice(old?.bids?.length||0);
    for(const bid of newBids){
      if(bid.supplier!=='Rahati Bayti'||!bid.contractorRemarks?.some(Boolean))continue;
      const id=cleanHeader(record.id);
      const base=(process.env.APP_BASE_URL||'https://abfm-snagging.onrender.com').replace(/\/$/,'');
      const remarks=bid.contractorRemarks.flatMap((remark,i)=>remark?['Item '+(i+1)+' · '+(record.snags[i]?.ref||'')+': '+remark]:[]);
      const body=['Rahati Bayti submitted a quotation with contractor remarks. Please review the remarks and any proposed scope changes before approval.',
        'Case: '+id,'Site: '+(record.site||''),'Quotation: '+bid.reference,
        ...remarks,'Review in Operations: '+base+'/operations#case='+encodeURIComponent(record.id)].join('\n');
      const addresses=[...new Set(String(settings.operationsEmail||'').split(',').map(address=>address.trim().toLowerCase()).filter(Boolean))];
      for(const to of addresses.length?addresses:[''])queued.push({event:'contractor-remarks-submitted',to,subject:'Rahati quotation — contractor remarks · '+id,body,reference:id});
    }
    let event=null,recipients=[];
    if(!old&&record.step===0){
      event='snagging-created';recipients=settings.engineerEmails;
    }else if(!old)continue;
    else if(old.step<1&&record.step===1){
      event='inspection-assigned';recipients=[record.engineerEmail||''];
    }else if(old.step<3&&record.step===3){
      event='rfq-issued';recipients=[settings.rahatiEmail];
    }else if(old.step<8&&record.step===8){
      event='work-authorized';recipients=[settings.rahatiEmail];
    }else if(old.step<10&&record.step===10){
      event='reinspection-requested';recipients=[settings.rahatiEmail,...settings.engineerEmails,record.engineerEmail||''];
    }
    if(!event)continue;
    const reference=cleanHeader((record.reference||record.id||'Snagging case')+(record.tenantName?' · '+record.tenantName:''));
    const site=cleanHeader(record.site||record.property||record.location||'');
    const url=(process.env.APP_BASE_URL||'https://abfm-snagging.onrender.com').replace(/\/$/,'');
    const detail=event==='snagging-created'
      ?'A new client snagging request has been created. Please review the request and assign an ABFM engineer.'
      :event==='inspection-assigned'
        ?'A snagging inspection has been assigned to you. Please review the case and complete the inspection in the application.'
      :event==='rfq-issued'
        ?'An RFQ has been issued to Rahati Bayti. Please sign in to review the scope and submit your quotation.'
        :event==='work-authorized'
          ?'The client has approved this job. You are authorized to start the work as per the approved scope and order details.'
          :'The vendor work completion report has been submitted and the case is ready for ABFM reinspection.';
    const subject=event==='snagging-created'?'New snagging request · '+reference:
      event==='inspection-assigned'?'Snagging inspection assigned · '+reference:
      event==='rfq-issued'?'RFQ received · '+reference:
      event==='work-authorized'?'Work authorized · '+reference:'Reinspection requested · '+reference;
    const body=[detail,'','Case: '+reference,site?'Property / site: '+site:'',
      record.tenantName?'Tenant name: '+cleanHeader(record.tenantName):'',
      record.rfq?.deadline?'Quotation deadline: '+record.rfq.deadline:'',
      record.order?'Order: '+record.order:'',
      record.ordered?'Order confirmation: '+record.ordered:'',
      'Open application: '+url+(event==='rfq-issued'||event==='work-authorized'||event==='reinspection-requested'?'/supplier':'/')
    ].filter(Boolean).join('\n');
    const targets=[...new Set(recipients.filter(validEmail))];
    if(!targets.length)queued.push({event,to:'',subject,body,reference});
    else for(const to of targets)queued.push({event,to,subject,body,reference});
  }
  const results=[];
  for(const message of queued){
    if(!validEmail(message.to)){
      console.warn('Workflow email skipped: recipient missing or invalid',message.event,message.reference);
      results.push({event:message.event,status:'missing-recipient'});
      continue;
    }
    try{
      await sendSmtpMail(message.to,message.subject,message.body);
      results.push({event:message.event,status:'sent'});
    }catch(error){
      console.error('Workflow email failed',message.event,message.reference,error.message);
      results.push({event:message.event,status:'failed'});
    }
  }
  return results;
}


const username = process.env.SNAGGING_USERNAME || 'abfm-admin';
const password = process.env.SNAGGING_PASSWORD;
if (!password || password.length < 16) {
  throw new Error('Set SNAGGING_PASSWORD to a unique password of at least 16 characters.');
}
const hash = input => createHash('sha256').update(input).digest();
const expectedUser = hash(username);
const expectedPassword = hash(password);
const sessionSeconds = 30 * 24 * 60 * 60;
const sessionTokenHash=token=>hash(token).toString('hex');
async function storeSession(token,identity){
  await pool.query(`INSERT INTO snagging_session(token_hash,username,role,legacy,credential_version,expires_at)
    VALUES($1,$2,$3,$4,$5,now()+($6 * interval '1 second'))`,
    [sessionTokenHash(token),identity.username,identity.role,Boolean(identity.legacy),identity.credentialVersion,sessionSeconds]);
}
async function removeSession(token){
  if(token)await pool.query('DELETE FROM snagging_session WHERE token_hash=$1',[sessionTokenHash(token)]);
}
async function removeUserSessions(account){
  await pool.query('DELETE FROM snagging_session WHERE username=$1',[account]);
}
async function loadSession(token){
  if(!token)return null;
  const {rows:[stored]}=await pool.query(`SELECT username,role,legacy,credential_version
    FROM snagging_session WHERE token_hash=$1 AND expires_at>now()`,[sessionTokenHash(token)]);
  if(!stored)return null;
  if(stored.legacy){
    if(stored.username!==username||stored.role!=='abfm'||stored.credential_version!==expectedPassword.toString('hex')){
      await removeSession(token);return null;
    }
    return {username:stored.username,role:stored.role,legacy:true,credentialVersion:stored.credential_version};
  }
  const {rows:[account]}=await pool.query('SELECT username,role,password_digest FROM snagging_user WHERE username=$1 AND enabled',[stored.username]);
  if(!account||account.role==='client'||account.role!==stored.role||account.password_digest!==stored.credential_version){
    await removeSession(token);return null;
  }
  return {username:stored.username,role:stored.role,legacy:false,credentialVersion:stored.credential_version};
}
const cleanup = setInterval(() => {
  pool.query('DELETE FROM snagging_session WHERE expires_at<=now()').catch(()=>{});
}, 60 * 60 * 1000);
cleanup.unref();

function roleCookieName(role){
  return role==='rahati'?'snagging_rahati_session':
    role==='operations'?'snagging_operations_session':
    role==='abfm'?'snagging_abfm_session':'snagging_session';
}
function cookieValue(req,name){
  const entry=(req.headers.cookie||'').split(';').map(value=>value.trim()).find(value=>value.startsWith(name+'='));
  const value=entry?.slice(name.length+1)||'';
  return /^[a-f0-9]{64}$/.test(value)?value:null;
}
function requestRole(req,pathname){
  let refererPath='';
  try{refererPath=new URL(req.headers.referer||'','http://localhost').pathname;}
  catch{}
  if((pathname==='/api/state'||pathname==='/api/database-storage'||pathname==='/app.js'||pathname==='/brand.js'||pathname==='/logout')&&refererPath.startsWith('/supplier'))return 'rahati';
  if((pathname==='/api/state'||pathname==='/api/database-storage'||pathname==='/app.js'||pathname==='/brand.js'||pathname==='/logout')&&refererPath.startsWith('/operations'))return 'operations';
  if(['/supplier','/supplier.js','/api/assigned','/api/supplier-action'].includes(pathname))return 'rahati';
  if(['/api/boq-correction-review','/api/case-metadata'].includes(pathname)&&refererPath.startsWith('/operations'))return 'operations';
  if(pathname.startsWith('/api/operations-attachment/'))return 'operations';
  if(pathname.startsWith('/api/supplier-attachment/'))return 'rahati';
  if(['/operations','/operations.js','/api/operations-state','/api/operations-action','/api/operations-rahati-search'].includes(pathname))return 'operations';
  return 'abfm';
}
function sessionCookie(req, token, maxAge, role) {
  const secure = req.socket.encrypted || process.env.RENDER === 'true';
  return roleCookieName(role) + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + maxAge + (secure ? '; Secure' : '');
}

function signIn(res, invalid = false) {
  res.writeHead(invalid ? 401 : 200, {'Content-Type':'text/html; charset=utf-8'});
  res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in | ABFM Snagging</title><meta name="theme-color" content="#313342"><link rel="manifest" href="/app.webmanifest"><link rel="apple-touch-icon" href="/app-icon-192.png"><link rel="icon" href="/app-icon-192.png"><link rel="stylesheet" href="/style.css"><main class="sign-in"><article><h1>ABFM Snagging</h1>'+
    (invalid ? '<p class="error" role="alert">Incorrect username or password.</p>' : '')+
    '<form method="post" action="/login"><label>Username<input name="username" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button>Sign in</button></form></article></main></html>');
}

async function login(req, res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) {
      res.writeHead(413);
      res.end('Sign-in request is too large.');
      return;
    }
    chunks.push(chunk);
  }
  const form = new URLSearchParams(Buffer.concat(chunks).toString());
  const userMatches = timingSafeEqual(hash(form.get('username') || ''), expectedUser);
  const passwordMatches = timingSafeEqual(hash(form.get('password') || ''), expectedPassword);
  let identity;
  if(userMatches){
    if(!passwordMatches)return signIn(res,true);
    identity={username,role:'abfm',legacy:true,credentialVersion:expectedPassword.toString('hex')};
  }else{
    const {rows:[account]}=await pool.query('SELECT username,role,password_digest FROM snagging_user WHERE username=$1 AND enabled',[form.get('username')]);
    if(!account||account.role==='client'||!await verifyPassword(form.get('password')||'',account.password_digest))return signIn(res,true);
    identity={username:account.username,role:account.role,legacy:false,credentialVersion:account.password_digest};
  }
  const token = randomBytes(32).toString('hex');
  await storeSession(token,identity);
  res.writeHead(303, {Location:identity.role==='rahati'?'/supplier':identity.role==='operations'?'/operations':'/', 'Set-Cookie':sessionCookie(req, token, sessionSeconds, identity.role)});
  res.end();
}
const routes = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.webmanifest', ['app.webmanifest', 'application/manifest+json; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/brand.js', ['brand.js', 'text/javascript; charset=utf-8']],
  ['/supplier', ['supplier.html','text/html; charset=utf-8']],
  ['/supplier.js', ['supplier.js','text/javascript; charset=utf-8']],
  ['/operations', ['operations.html','text/html; charset=utf-8']],
  ['/operations.js', ['operations.js','text/javascript; charset=utf-8']]
]);
function respondJson(res,status,data){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
}
async function stateApi(req,res,pathname,session){
  if(!session)return respondJson(res,401,{error:'Sign in again to access saved records.'});
  let identity=session;
  if(!session.legacy){
    const {rows:[account]}=await pool.query('SELECT username,role,supplier,properties FROM snagging_user WHERE username=$1 AND enabled',[session.username]);
    if(!account||account.role==='client')return respondJson(res,403,{error:'This account is disabled.'});
    identity=account;
  }
  const attachmentRoute=pathname.match(/^\/api\/(case|operations|supplier)-attachment\/(SG-[A-Z0-9-]{1,40})\/([a-f0-9]{64})(\/preview)?$/i);
  if(attachmentRoute&&req.method==='GET'){
    const role=attachmentRoute[1]==='operations'?'operations':attachmentRoute[1]==='supplier'?'rahati':'abfm';
    if(identity.role!==role)return respondJson(res,403,{error:'This attachment requires an authorized case account.'});
    // Enforce the same supplier-level field and case visibility as the assigned endpoint.
    const mediaStorage=role==='rahati'?{getAttachment:(id,digest,metadataOnly)=>storage.getAttachment(id,digest,metadataOnly,record=>assignedRecords({cases:[record]},identity)[0])}:storage;
    return require('./case-media').serveAttachment(mediaStorage,res,attachmentRoute[2],attachmentRoute[3],Boolean(attachmentRoute[4]));
  }
  if(pathname==='/api/operations-rahati-search'&&req.method==='GET'){
    if(identity.role!=='operations')return respondJson(res,403,{error:'Only Operations can search cases assigned to Rahati Bayti.'});
    const query=String(new URL(req.url,'http://localhost').searchParams.get('q')||'').trim().toLocaleLowerCase();
    if(query.length<2)return respondJson(res,200,{records:[]});
    const {state}=await storage.getPacked();
    const records=state.cases.filter(record=>[3,9].includes(record.step)&&
      [record.id,record.site,record.building,record.tenantName,record.client,record.quotationReference].filter(Boolean).join(' ').toLocaleLowerCase().includes(query))
      .map(record=>({id:record.id,site:record.site,building:record.building||'',tenantName:record.tenantName||'',step:record.step,assignment:'Under Rahati Bayti'}));
    return respondJson(res,200,{records});
  }
  if(pathname==='/api/database-storage'&&req.method==='GET'){
    if(identity.role!=='abfm')return respondJson(res,403,{error:'Only ABFM administrators can view database storage.'});
    try{return respondJson(res,200,await readDatabaseStorage());}
    catch(error){
      console.error('Database storage status unavailable',error.code||error.name);
      return respondJson(res,503,{error:'Database storage measurement is temporarily unavailable.'});
    }
  }
  if(pathname==='/api/financial-summary'&&req.method==='GET'){
    if(identity.role!=='abfm')return respondJson(res,403,{error:'Only ABFM administrators can access the financial report.'});
    const {state}=await storage.getPacked();return respondJson(res,200,{rows:financialSummary(state)});
  }
  if(pathname==='/api/notification-settings'&&req.method==='GET'){
    if(identity.role!=='abfm')return respondJson(res,403,{error:'Only ABFM administrators can view notification settings.'});
    return respondJson(res,200,{settings:await getNotificationSettings(),smtpConfigured:Boolean(smtpPass)});
  }
  if(req.method==='GET'&&pathname==='/api/assigned'){
    if(identity.role==='abfm')return respondJson(res,403,{error:'Use the ABFM case workspace.'});
    const params=new URL(req.url,'http://localhost').searchParams;
    const compact=params.get('view')==='cases';
    const known=params.get('revision');
    if(compact&&known!==null&&/^\d+$/.test(known)&&Number.isSafeInteger(Number(known))){
      const revision=await storage.getRevision();
      if(revision===Number(known))return respondJson(res,200,{revision,unchanged:true});
    }
    const {revision,state}=await storage.getPacked();
    const records=assignedRecords(state,identity).map(record=>({
      ...record,...(record.stage==='quotation'?{targetBudget:supplierNoticeTarget(state.cases.find(c=>c.id===record.id))}:{})
    }));
    if(compact){
      const chosen=params.get('case');
      // Only the selected case receives details; current clients request protected media links.
      const selected=records.find(record=>record.id===chosen);
      const summaries=records.map(supplierCaseSummary);
      if(selected)summaries[records.indexOf(selected)]=params.get('media')==='links'&&identity.role==='rahati'?caseMediaLinks(selected,selected.id,'rahati'):await storage.hydrateProjection(selected);
      return respondJson(res,200,{revision,records:summaries,caseView:true});
    }
    // Existing open browser tabs retain the old API contract until refreshed.
    return respondJson(res,200,{revision,records:await storage.hydrateProjection(records)});
  }
  const deleteCasesWrite=pathname==='/api/delete-cases'&&req.method==='PUT';
  if(deleteCasesWrite&&identity.role!=='abfm')return respondJson(res,403,{error:'Only ABFM administrators can delete cases.'});
  const supplierWrite=pathname==='/api/supplier-action'&&req.method==='PUT';
  const operationsWrite=pathname==='/api/operations-action'&&req.method==='PUT';
  const notificationWrite=pathname==='/api/notification-settings'&&req.method==='PUT';
  const operationsState=pathname==='/api/operations-state';
  const revisionParam=new URL(req.url,'http://localhost').searchParams.get('revision');
  const knownRevision=revisionParam!==null&&/^\d+$/.test(revisionParam)?Number(revisionParam):null;
  const caseMetadata=pathname==='/api/case-metadata'&&req.method==='PUT';
  const viewParams=new URL(req.url,'http://localhost').searchParams;
  if(req.method==='GET'&&viewParams.get('view')==='cases'&&((pathname==='/api/state'&&identity.role==='abfm')||(operationsState&&identity.role==='operations'))){
    return respondJson(res,200,await storage.getCaseView(viewParams.get('case'),knownRevision,viewParams.get('media')==='links'?identity.role:null));
  }
  if(caseMetadata&&!['abfm','operations'].includes(identity.role))return respondJson(res,403,{error:'Only Admin and Operations can update location details.'});
  const correctionReview=pathname==='/api/boq-correction-review'&&req.method==='PUT';
  if(operationsState&&identity.role!=='operations')return respondJson(res,403,{error:'Operations account required.'});
  if(identity.role==='operations'){
    if(operationsState&&req.method==='GET')return respondJson(res,200,await storage.get(knownRevision));
    if(req.method==='GET'&&pathname==='/api/state'){const result=await storage.get();const cases=result.state.cases.map(record=>[3,9].includes(record.step)?{id:record.id,step:record.step,site:record.site,tenantName:record.tenantName,building:record.building,client:record.client,quotationReference:record.quotationReference,locked:true}:record);return respondJson(res,200,{...result,state:{...result.state,cases}});}
    if(!operationsWrite&&!operationsState&&!correctionReview&&!caseMetadata)return respondJson(res,403,{error:'Operations can update case information, confirm inspections, and issue RFQs.'});
  }
  if(identity.role!=='abfm'&&(!supplierWrite||identity.role!=='rahati')&&!operationsWrite&&!operationsState&&!correctionReview&&!caseMetadata)return respondJson(res,403,{error:'This operation requires an ABFM account.'});
  if(req.method==='GET'&&pathname==='/api/state')return respondJson(res,200,await storage.get(knownRevision));
  if(req.method==='GET'&&pathname==='/api/export'){
    res.setHeader('Content-Disposition','attachment; filename="abfm-snagging-data.json"');
    return respondJson(res,200,await storage.get());
  }
  const mode=caseMetadata?'case-metadata':correctionReview?'boq-correction-review':operationsState?'operations-case-save':pathname==='/api/migration'?'migration':pathname==='/api/state'?'save':deleteCasesWrite?'delete-cases':supplierWrite?'supplier':operationsWrite?'operations-action':notificationWrite?'notification-settings':pathname==='/api/rahati-account'?'account':pathname==='/api/operations-account'?'operations-account':null;
  if(!mode||req.method!=='PUT')return respondJson(res,404,{error:'Unknown storage operation.'});
  if(['cross-site','same-site'].includes(req.headers['sec-fetch-site'])||
    req.headers['content-type']?.split(';')[0].trim()!=='application/json'){
    return respondJson(res,403,{error:'Submit the request from the signed-in application.'});
  }
  let length=0;
  const chunks=[];
  for await (const chunk of req){
    length+=chunk.length;
    if(length>32*1024*1024){respondJson(res,413,{error:mode==='migration'?'This import is too large. Import fewer records at a time.':'The save exceeded the upload limit. Keep your inspection details and reopen the updated case page before retrying.'});return;}
    chunks.push(chunk);
  }
  let payload;
  try{payload=JSON.parse(Buffer.concat(chunks).toString());}
  catch{return respondJson(res,400,{error:'Invalid save payload.'});}
  if(!payload||typeof payload!=='object')return respondJson(res,400,{error:'Invalid save payload.'});
  const compact=payload.caseView===true&&['abfm','operations'].includes(identity.role);
  const selectedId=typeof payload.selectedCaseId==='string'?payload.selectedCaseId:payload.caseId;
  const writeOptions={trustedReferences:true,...(compact?{response:'compact',caseId:selectedId,mediaRole:identity.role}:{})};
  const noHydration={trustedReferences:true,response:'none'};
  const getSaveState=()=>Array.isArray(payload.changed)?storage.getPacked(compact?[]:payload.changed.map(c=>c?.id).filter(Boolean)):storage.get();
  // Preserve old browser clients: full-state requests must still receive their existing response format.

  if(mode==='case-metadata'){
    const {revision,state}=await storage.getPacked();
    if(revision!==payload.revision)return respondJson(res,409,{error:'The case changed. Refresh live records before editing.'});
    const c=state.cases.find(x=>x.id===payload.caseId);if(!c)return respondJson(res,404,{error:'Case not found.'});
    const values=payload.values;if(!values||typeof values.site!=='string'||!values.site.trim()||values.site.length>300||['tenantName','building'].some(key=>typeof values[key]!=='string'||values[key].length>200))return respondJson(res,400,{error:'Enter valid building, tenant and property details.'});
    const changed=['site','building','tenantName'].filter(key=>(c[key]||'')!==values[key].trim());
    if(!changed.length)return respondJson(res,200,compact?await storage.getCaseView(selectedId,null,identity.role):await storage.get());
    for(const key of changed)c[key]=values[key].trim();
    c.history.unshift({event:(identity.role==='abfm'?'Admin':'Operations')+' updated property details · '+changed.join(', '),time:new Date().toISOString()});
    return respondJson(res,200,await storage.write(revision,state,identity.username,mode,writeOptions));
  }
  if(mode==='boq-correction-review'){
    if(!['abfm','operations'].includes(identity.role))return respondJson(res,403,{error:'Only ABFM can review corrections.'});
    const {revision,state}=await storage.getPacked();
    if(revision!==payload.revision)return respondJson(res,409,{error:'The case changed. Reload before reviewing.'});
    const c=state.cases.find(x=>x.id===payload.caseId);
    if(!c)return respondJson(res,404,{error:'Case not found.'});
    reviewBoqCorrection(c,identity,payload,state.catalog);
    const saved=await storage.write(revision,state,identity.username,mode,writeOptions);
    return respondJson(res,200,saved);
  }
  if(mode==='notification-settings'){
    if(identity.role!=='abfm')return respondJson(res,403,{error:'Only ABFM administrators can edit notification settings.'});
    const rahatiEmail=typeof payload.rahatiEmail==='string'?payload.rahatiEmail.trim():'';
    const operationsEmail=typeof payload.operationsEmail==='string'?payload.operationsEmail.trim():null;
    if(operationsEmail&&operationsEmail.split(',').some(address=>!validEmail(address.trim())))return respondJson(res,400,{error:'Enter a valid Operations email address.'});
    const rawEmails=Array.isArray(payload.engineerEmails)?payload.engineerEmails:
      typeof payload.engineerEmails==='string'?payload.engineerEmails.split(/[\n,;]+/):[];
    const engineerEmails=[...new Set(rawEmails.map(value=>String(value||'').trim()).filter(Boolean))];
    if(!validEmail(rahatiEmail))return respondJson(res,400,{error:'Enter a valid Rahati Bayti email address.'});
    if(!engineerEmails.length||engineerEmails.length>20||engineerEmails.some(value=>!validEmail(value)))
      return respondJson(res,400,{error:'Enter between 1 and 20 valid engineer email addresses, separated by commas or new lines.'});
    await ensureNotificationSettings();
    await pool.query(`UPDATE snagging_notification_settings SET rahati_email=$1,engineer_emails=$2,updated_by=$3,operations_email=COALESCE($4,operations_email),updated_at=now() WHERE id=1`,
      [rahatiEmail,engineerEmails,identity.username,operationsEmail]);
    return respondJson(res,200,{settings:await getNotificationSettings()});
  }
  if(mode==='account'||mode==='operations-account'){
    if(identity.role!=='abfm')return respondJson(res,403,{error:'Only ABFM can configure user accounts.'});
    if(typeof payload.password!=='string'||payload.password.length<16||payload.password.length>256)return respondJson(res,400,{error:'Use a unique password of 16 to 256 characters.'});
    const isOperations=mode==='operations-account';
    const account=isOperations?'operations':'rahati-bayti';
    const role=isOperations?'operations':'rahati';
    const supplier=isOperations?null:'Rahati Bayti';
    if(username===account)return respondJson(res,409,{error:'The account username cannot be the same as the ABFM username.'});
    const digest=await passwordDigest(payload.password);
    const result=await pool.query(`
      WITH change AS (
        INSERT INTO snagging_user(username,password_digest,role,supplier) VALUES($1,$2,$4,$5)
        ON CONFLICT(username) DO UPDATE SET password_digest=EXCLUDED.password_digest, enabled=true
        WHERE snagging_user.role=$4 RETURNING username
      )
      INSERT INTO snagging_security_audit(actor,target_user,action)
      SELECT $3,username,$6 FROM change
    `,[account,digest,identity.username,role,supplier,isOperations?'Operations account password configured':'Rahati account password configured']);
    if(!result.rowCount)return respondJson(res,409,{error:'That username is assigned to another role.'});
    await removeUserSessions(account);
    return respondJson(res,200,{username:account});
  }
  if(mode==='operations-action'){
    if(identity.role!=='operations')return respondJson(res,403,{error:'Only Operations can update case information, confirm inspections, or issue RFQs.'});
    if(!['register-case','update-case-information','edit-snag','delete-snag','reject-quotation','record-cs-approval','confirm-inspection','confirm-no-work','issue-rfq'].includes(payload.action))return respondJson(res,400,{error:'Unknown Operations action.'});
    const {revision,state}=await storage.getPacked();
    if(revision!==payload.revision)return respondJson(res,409,{error:'The case changed on another device. Reload before submitting.'});
    if(payload.action==='register-case'){
      const fields=payload.fields&&typeof payload.fields==='object'&&!Array.isArray(payload.fields)?payload.fields:{};
      const limits={client:200,site:300,tenantName:200,building:200,contact:200,request:5000,inspection:100,reinstatement:100};
      if(Object.entries(fields).some(([key,value])=>!Object.hasOwn(limits,key)||typeof value!=='string'||value.length>limits[key]))
        return respondJson(res,400,{error:'Submit valid request details.'});
      const record={id:'SG-'+randomUUID().slice(0,8).toUpperCase(),...Object.fromEntries(Object.keys(limits).map(key=>[key,String(fields[key]||'').trim()])),step:0,snags:[],bids:[],history:[{event:'Operations registered client snagging request',time:new Date().toISOString()}]};
      if(!record.client||!record.site||!record.contact||!record.request)return respondJson(res,400,{error:'Complete client, property, contact, and request details.'});
      const ids=[record.inspection,record.reinstatement].filter(Boolean);
      if(state.cases.some(c=>ids.some(id=>id===String(c.inspection||'').trim()||id===String(c.reinstatement||'').trim())))
        return respondJson(res,409,{error:'That CAFM task ID is already linked to another case.'});
      state.cases.unshift(record);
      const saved=await storage.write(revision,state,identity.username,mode,noHydration);
      return respondJson(res,200,{saved:true,revision:saved.revision,caseId:record.id});
    }
    const record=state.cases.find(c=>c.id===payload.caseId);
    if(!record)return respondJson(res,404,{error:'Case not found.'});
    if(payload.action==='record-cs-approval'){
      if(record.step!==5)return respondJson(res,409,{error:'CS approval can only be recorded at CS Approval.'});
      const approver=typeof payload.fields?.approver==='string'?payload.fields.approver.trim():'';
      if(!approver||approver.length>200)return respondJson(res,400,{error:'Enter the CS approver name (maximum 200 characters).'});
      const bid=Number.isInteger(record.awardedBid)?record.bids[record.awardedBid]:null;
      if(!bid||!record.award||bid.supplier!==record.award)return respondJson(res,409,{error:'The selected quotation is missing. Ask Admin to review the award.'});
      const now=new Date().toISOString();
      record.history.unshift({event:'CS approved by '+approver+' · quotation '+String(bid.reference||'')+' · recorded by '+identity.username,time:now});
      record.step=6;
      record.history.unshift({event:'Client Submission',time:now});
      const saved=await storage.write(revision,state,identity.username,mode,noHydration);
      return respondJson(res,200,{saved:true,revision:saved.revision,csApproved:true});
    }
    if(payload.action==='issue-rfq'){
      if(record.step!==2)return respondJson(res,409,{error:'RFQs can only be issued from Snags Confirmed.'});
      if(!Array.isArray(record.snags)||!record.snags.length)return respondJson(res,400,{error:'Add at least one confirmed snag before issuing an RFQ.'});
      const fields=payload.fields&&typeof payload.fields==='object'&&!Array.isArray(payload.fields)?payload.fields:{};
      const deadline=typeof fields.deadline==='string'?fields.deadline.trim():'';
      const instructions=typeof fields.instructions==='string'?fields.instructions.trim():'';
      if(Object.keys(fields).some(key=>!['deadline','instructions'].includes(key))||
        (deadline&&!/^\d{4}-\d{2}-\d{2}$/.test(deadline))||instructions.length>2000){
        return respondJson(res,400,{error:'Enter a valid quotation deadline and site instructions.'});
      }
      const pricing=[];
      for(const snag of record.snags){
        if(snag.source==='Non-BOQ'||String(snag.ref||'').startsWith('NBOQ-'))continue;
        const line=(state.catalog||[]).find(item=>item.ref===snag.ref);
        if(!line)return respondJson(res,400,{error:snag.ref+' is not in the current BOQ. Reimport the latest BOQ or reselect this snag before RFQ.'});
        if(!Number.isFinite(line.budget)||!Number.isFinite(line.rate)){
          return respondJson(res,400,{error:snag.ref+' has no numeric Vendor Budget or ABFM BOQ Price in the current BOQ. Check the workbook row and reimport it.'});
        }
        pricing.push({snag,line});
      }
      const previousState=structuredClone(state);
      for(const {snag,line} of pricing){
        snag.budget=line.budget;snag.rate=line.rate;
        if(line.serial)snag.serial=line.serial;
      }
      record.published=true;
      record.rfq={deadline,instructions};
      record.step=3;
      record.history.unshift({event:'Operations issued RFQ to Rahati Bayti',time:new Date().toISOString()});
      const saved=await storage.write(revision,state,identity.username,mode,noHydration);
      const notifications=await workflowEmails(previousState,state);
      return respondJson(res,200,{saved:true,revision:saved.revision,notifications});
    }
    if(payload.action==='confirm-inspection'||payload.action==='confirm-no-work'){
      if(payload.action==='confirm-inspection'&&record.step!==1)return respondJson(res,409,{error:'Inspection confirmation is only available during Inspection Assigned.'});
      if(payload.action==='confirm-no-work'&&record.step!==1&&record.step!==2)return respondJson(res,409,{error:'No-work confirmation is only available during Inspection Assigned or Snags Confirmed.'});
      if(payload.action==='confirm-inspection'&&!record.snags.length)return respondJson(res,400,{error:'Add at least one confirmed snag before moving to Snags Confirmed.'});
      if(payload.action==='confirm-no-work'&&record.snags.length)return respondJson(res,400,{error:'This case still has snag items. Confirm those items or resolve them before selecting no reinstatement work.'});
      record.published=true;
      if(payload.action==='confirm-inspection'){
        delete record.noWork;
        record.step=2;
        record.history.unshift({event:'Operations confirmed inspection and moved case to Snags Confirmed',time:new Date().toISOString()});
      }else{
        record.noWork=true;
        record.step=11;
        record.history.unshift({event:'Operations confirmed inspection · no reinstatement work required',time:new Date().toISOString()});
      }
      const saved=await storage.write(revision,state,identity.username,mode,noHydration);
      return respondJson(res,200,{saved:true,revision:saved.revision,stageConfirmed:payload.action==='confirm-inspection',noWorkConfirmed:payload.action==='confirm-no-work'});
    }
    if(payload.action==='edit-snag'||payload.action==='delete-snag'){
      if(record.step!==1&&record.step!==2)return respondJson(res,409,{error:'Snag items can only be edited or deleted during Inspection Assigned or Snags Confirmed.'});
      const index=payload.index;
      if(!Number.isInteger(index)||index<0||index>=record.snags.length)return respondJson(res,404,{error:'Snag item not found.'});
      const snag=record.snags[index];
      if(payload.action==='delete-snag'){
        record.snags.splice(index,1);
        record.history.unshift({event:'Operations deleted '+(record.step===2?'confirmed ':'')+'snag item '+String(snag.ref||index+1)+' during '+(record.step===2?'Snags Confirmed':'Inspection Assigned'),time:new Date().toISOString()});
        if(record.step===2&&record.bids.length){const refs=record.bids.map(bid=>bid.reference).filter(Boolean);record.bids=[];delete record.award;delete record.awardedBid;delete record.quoteResubmissionRequested;record.history[0].event+=' · prior quotations cleared ('+refs.join(', ')+')';}
      }else{
        const fields=payload.fields&&typeof payload.fields==='object'&&!Array.isArray(payload.fields)?payload.fields:{};
        const description=typeof fields.description==='string'?fields.description.trim():'';
        const unit=typeof fields.unit==='string'?fields.unit.trim():'';
        const notes=typeof fields.notes==='string'?fields.notes.trim():'';
        const qty=fields.qty;
        const allowedFields=record.step===2?['description','unit','notes','qty','before']:['description','unit','notes','qty'];
        if(Object.keys(fields).some(key=>!allowedFields.includes(key))||
          !description||description.length>5000||!unit||unit.length>100||
          typeof notes!=='string'||notes.length>5000||
          !Number.isFinite(qty)||qty<=0||qty>1e8||Math.round(qty*100)/100!==qty||
          (Object.hasOwn(fields,'before')&&(typeof fields.before!=='string'||!/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(fields.before)))){
          return respondJson(res,400,{error:'Enter a valid scope, quantity, unit, and optional before photo.'});
        }
        const updates={description,qty,unit,notes};
        if(Object.hasOwn(fields,'before'))updates.before=fields.before;
        const changed=Object.keys(updates).filter(key=>String(snag[key]??'')!==String(updates[key]));
        if(!changed.length)return respondJson(res,200,{saved:true,unchanged:true,revision});
        Object.assign(snag,updates);
        const oldQuoteRefs=record.step===2?record.bids.map(bid=>bid.reference).filter(Boolean):[];
        if(oldQuoteRefs.length){record.bids=[];delete record.award;delete record.awardedBid;delete record.quoteResubmissionRequested;}
        const stageName=record.step===2?'Snags Confirmed':'Inspection Assigned';
        record.history.unshift({event:'Operations edited '+(record.step===2?'confirmed ':'')+'snag item '+String(snag.ref||index+1)+' · '+changed.join(', ')+(oldQuoteRefs.length?' before RFQ; prior quotations cleared ('+oldQuoteRefs.join(', ')+')':'')+' · '+stageName,time:new Date().toISOString()});
      }
      const saved=await storage.write(revision,state,identity.username,mode,noHydration);
      return respondJson(res,200,{saved:true,revision:saved.revision});
    }
    if(payload.action==='update-case-information'){
      if(record.step===3||record.step===9)return respondJson(res,403,{error:'Operations cannot edit cases in RFQ Issued or In Progress.'});
      const limits={client:200,site:300,tenantName:200,building:200,contact:200,request:5000,inspection:100,reinstatement:100};
      const entries=payload.fields&&typeof payload.fields==='object'&&!Array.isArray(payload.fields)?Object.entries(payload.fields):[];
      if(!entries.length||entries.some(([key,value])=>!Object.hasOwn(limits,key)||typeof value!=='string'||value.length>limits[key])){
        return respondJson(res,400,{error:'Submit valid case information fields.'});
      }
      const updates=Object.fromEntries(entries.map(([key,value])=>[key,value.trim()]));
      if(!updates.client||!updates.site)return respondJson(res,400,{error:'Client name and property / unit are required.'});
      for(const taskId of [updates.inspection,updates.reinstatement].filter(Boolean)){
        const duplicate=state.cases.some(other=>other.id!==record.id&&[other.inspection,other.reinstatement].some(value=>String(value||'').trim()===taskId));
        if(duplicate)return respondJson(res,409,{error:'That CAFM task ID is already linked to another case.'});
      }
      const changed=Object.keys(updates).filter(key=>String(record[key]||'')!==updates[key]);
      if(!changed.length)return respondJson(res,200,{saved:true,unchanged:true,revision});
      Object.assign(record,updates);
      record.history.unshift({event:'Operations updated case information · '+changed.join(', '),time:new Date().toISOString()});
      const saved=await storage.write(revision,state,identity.username,mode,noHydration);
      return respondJson(res,200,{saved:true,revision:saved.revision});
    }
    const reason=typeof payload.reason==='string'?payload.reason.trim().slice(0,1000):'';
    if(!reason)return respondJson(res,400,{error:'Enter a reason for rejecting the quotation.'});
    if(record.step!==5||!record.bids.some(bid=>bid.supplier==='Rahati Bayti')){
      return respondJson(res,409,{error:'Only a Rahati quotation at CS Approval can be returned for resubmission.'});
    }
    record.step=4;
    record.award=null;
    delete record.awardedBid;
    record.quoteResubmissionRequested=true;
    record.history.unshift({event:'Operations rejected Rahati quotation and requested resubmission · '+reason,time:new Date().toISOString()});
    const saved=await storage.write(revision,state,identity.username,mode,noHydration);
    return respondJson(res,200,{saved:true,revision:saved.revision});
  }
  if(mode==='supplier'){
    if(identity.role!=='rahati')return respondJson(res,403,{error:'Only the assigned supplier can submit this action.'});
    const {revision,state}=await storage.getPacked();
    if(revision!==payload.revision)return respondJson(res,409,{error:'The case changed on another device. Reload before submitting.'});
    const record=state.cases.find(c=>c.id===payload.caseId);
    if(!record)return respondJson(res,404,{error:'Assigned case not found.'});
    const previousState=structuredClone(state);
    applySupplierAction(record,identity,payload,new Date(),state.catalog||[]);
    const saved=await storage.write(revision,state,identity.username,mode,noHydration);
    const notifications=await workflowEmails(previousState,state);
    return respondJson(res,200,{saved:true,revision:saved.revision,notifications});
  }
  if(mode==='delete-cases')return respondJson(res,200,await storage.deleteCases(payload.revision,payload.caseIds,identity.username,writeOptions));
  if(mode==='operations-case-save'){
    const {revision:currentRevision,state:previousState}=await getSaveState();
    const committed=committedInspection(payload,previousState);
    if(committed&&compact)return respondJson(res,200,{...await storage.getCaseView(committed,null,identity.role),alreadySaved:true});
    if(currentRevision!==payload.revision)return respondJson(res,409,{error:'The case changed on another device. Reload before submitting.'});
    const incoming=expandCaseChanges(payload,previousState,compact);
    if(!incoming||!Array.isArray(incoming.cases)||!isDeepStrictEqual(incoming.catalog,previousState.catalog))return respondJson(res,403,{error:'Operations cannot change the master BOQ.'});
    const prior=new Map(previousState.cases.map(c=>[c.id,c]));
    const ids=new Set(incoming.cases.map(c=>c.id));
    if(ids.size!==incoming.cases.length||previousState.cases.some(c=>!ids.has(c.id)))return respondJson(res,403,{error:'Operations cannot delete cases.'});
    const changed=incoming.cases.filter(c=>!isDeepStrictEqual(c,prior.get(c.id)));
    if(changed.length>1)return respondJson(res,403,{error:'Update one case at a time.'});
    for(const c of changed){
      const old=prior.get(c.id);
      if(!old){
        if(c.step!==0||c.snags?.length||c.bids?.length)return respondJson(res,403,{error:'New requests must begin at Received.'});
        continue;
      }
      const next=c.step,from=old.step;
      if([3,9,11].includes(from)){
        const allowed=new Set(['site','tenantName','building','history']);
        const protectedFields=new Set([...Object.keys(old),...Object.keys(c)]);
        if([...protectedFields].some(key=>!allowed.has(key)&&!isDeepStrictEqual(old[key],c[key])))return respondJson(res,403,{error:'Only location and tenant details can be edited at this stage.'});
        if(typeof c.site!=='string'||!c.site.trim()||c.site.length>300||['tenantName','building'].some(key=>c[key]!=null&&(typeof c[key]!=='string'||c[key].length>200)))return respondJson(res,400,{error:'Enter valid location and tenant details.'});
        const changes=['site','tenantName','building'].filter(key=>!isDeepStrictEqual(old[key],c[key]));
        c.history=changes.length?[{event:'Operations updated case information · '+changes.join(', '),time:new Date().toISOString()},...old.history]:old.history;
      }
      const noWork=(from===1||from===2)&&next===11&&c.noWork===true&&!c.snags?.length;
      const reject=from===5&&next===4&&c.quoteResubmissionRequested===true&&!c.award;
      const reapproval=from===6&&next===5&&!isDeepStrictEqual(c.quotationDetails,old.quotationDetails);
      const failed=from===10&&next===9&&c.snags?.some(s=>s.result!=='Pass');
      if(next!==from&&next!==from+1&&!noWork&&!reject&&!reapproval&&!failed)return respondJson(res,403,{error:'Administrative rollback is restricted to Admin.'});
      if(from===11&&next!==11)return respondJson(res,403,{error:'Closed cases cannot be reopened by Operations.'});
      if(c.quotationReference!==old.quotationReference)return respondJson(res,403,{error:'Quotation reference cannot be changed.'});
    }
    const saved=await storage.write(payload.revision,incoming,identity.username,mode,Array.isArray(payload.changed)?writeOptions:{});
    const appendOnly=Array.isArray(payload.changed)&&payload.changed.length===1&&Boolean(payload.changed[0]?.appendInspection);
    const notifications=appendOnly?[]:await workflowEmails(previousState,incoming).catch(error=>{
      console.error('Workflow notification could not be completed after save',error.code||error.name);
      return [{event:'workflow-notification',status:'failed'}];
    });
    return respondJson(res,200,{...saved,notifications});
  }
  if(mode==='save'){
    const {revision:currentRevision,state:previousState}=await getSaveState();
    const committed=committedInspection(payload,previousState);
    if(committed&&compact)return respondJson(res,200,{...await storage.getCaseView(committed,null,identity.role),alreadySaved:true});
    if(currentRevision!==payload.revision)return respondJson(res,409,{error:'The case changed on another device. Reload before submitting.'});
    const incoming=expandCaseChanges(payload,previousState,compact);
    const saved=await storage.write(payload.revision,incoming,identity.username,mode,Array.isArray(payload.changed)?writeOptions:{});
    const appendOnly=Array.isArray(payload.changed)&&payload.changed.length===1&&Boolean(payload.changed[0]?.appendInspection);
    const notifications=appendOnly?[]:await workflowEmails(previousState,incoming).catch(error=>{
      console.error('Workflow notification could not be completed after save',error.code||error.name);
      return [{event:'workflow-notification',status:'failed'}];
    });
    return respondJson(res,200,{...saved,notifications});
  }
  return respondJson(res,200,await storage.write(payload.revision,payload.state,identity.username,mode));
}
function expandCaseChanges(payload,previous,compact=false){
  if(!Object.hasOwn(payload,'changed'))return payload.state;
  if(!Array.isArray(payload.changed))throw new StorageError(400,'Invalid case changes.');
  const records=new Map(previous.cases.map(c=>[c.id,c]));
  for(const raw of payload.changed){
    const record=compact&&raw?.id?unpackCaseMedia(raw,raw.id,records.get(raw.id)):raw;
    if(record?.appendInspection){
      const old=records.get(record.id);
      const {line,activity}=record.appendInspection;
      if(old?.step!==1||!line||typeof line.ref!=='string'||typeof activity?.event!=='string')
        throw new StorageError(400,'Invalid inspection addition.');
      records.set(record.id,{...old,snags:[...old.snags,line],history:[activity,...old.history]});
      continue;
    }
    if(!record||typeof record.id!=='string'||!Array.isArray(record.snags))throw new StorageError(400,'Invalid case update.');
    const original=records.get(record.id);
    const snags=record.snags.map((line,i)=>{
      if(typeof line!=='number')return line;
      if(line!==i||!original?.snags?.[i])throw new StorageError(400,'Invalid inspection line reference.');
      return original.snags[i];
    });
    records.set(record.id,{...record,snags});
  }
  return {...previous,cases:[...records.values()],catalog:Object.hasOwn(payload,'catalog')?payload.catalog:previous.catalog};
}
async function handleRequest(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const pathname = req.url.split('?')[0];
  const sessionRole=requestRole(req,pathname==='/api/rfq-xls'?'/app.js':pathname);
  const cookieName=roleCookieName(sessionRole);
  const namedToken=cookieValue(req,cookieName);
  const legacyToken=cookieValue(req,'snagging_session');
  const token=namedToken||legacyToken;
  const session=await loadSession(token);
  if(pathname==='/api/rfq-xls'){
    if(!session||!['abfm','operations','rahati'].includes(session.role))return respondJson(res,403,{error:'Sign in to download the RFQ.'});
    return require('./rfq-xls')(req,res,respondJson);
  }
  if(pathname.startsWith('/api/')){
    return stateApi(req,res,pathname,session).catch(error=>{
      if(error instanceof StorageError)return respondJson(res,error.status,{error:error.message});
      console.error('Central storage operation failed',error.code||error.name);
      return respondJson(res,503,{error:'The server could not save or load the records. Your change was not confirmed. Please retry.'});
    });
  }
  if (req.method === 'POST' && (pathname === '/login' || pathname === '/logout')) {
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      res.writeHead(403);
      return res.end();
    }
    if (pathname === '/login') return login(req, res).catch(() => res.destroy());
    await removeSession(token);
    const clearCookies=[sessionCookie(req,'',0,session?.role||sessionRole)];
    if(legacyToken&&legacyToken===token)clearCookies.push(sessionCookie(req,'',0,null));
    res.writeHead(303, {Location:'/login', 'Set-Cookie':clearCookies});
    return res.end();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, {Allow: 'GET, HEAD'});
    return res.end();
  }
  if (pathname === '/login') return signIn(res);
  const icon=appIcons.get(pathname);
  if(icon){
    res.writeHead(200,{'Content-Type':'image/png'});
    return res.end(req.method==='HEAD'?undefined:icon);
  }
  if (!session && pathname !== '/style.css' && pathname !== '/app.webmanifest') {
    res.writeHead(303, {Location:'/login'});
    return res.end();
  }
  if(session?.role==='operations'){
    if(pathname==='/'||pathname==='/index.html'){
      res.writeHead(303,{Location:'/operations'});
      return res.end();
    }
    if(!['/operations','/operations.js','/app.js','/brand.js','/style.css','/app.webmanifest'].includes(pathname)){
      res.writeHead(403);
      return res.end('This page is restricted to the operations account.');
    }
  }else if(session&&session.role!=='abfm'){
    if(pathname==='/'||pathname==='/index.html'){
      res.writeHead(303,{Location:'/supplier'});
      return res.end();
    }
    if(!['/supplier','/supplier.js','/app.js','/brand.js','/style.css','/app.webmanifest'].includes(pathname)){
      res.writeHead(403);
      return res.end('This page is restricted to ABFM accounts.');
    }
  }else if(session?.role==='abfm'&&pathname==='/supplier'){
    res.writeHead(303,{Location:'/'});
    return res.end();
  }
  const asset = routes.get(pathname);
  if (!asset) {
    res.writeHead(404);
    return res.end('Not found.');
  }
  const [filename, type] = asset;
  fs.readFile(path.join(__dirname, 'public', filename), (error, data) => {
    if (error) {
      res.writeHead(500);
      return res.end('Unable to load application asset.');
    }
    res.writeHead(200, {'Content-Type': type});
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

const server = http.createServer((req,res)=>{
  handleRequest(req,res).catch(error=>{
    if(res.headersSent)return res.destroy();
    console.error('Request handling failed',error.code||error.name);
    if(req.url.startsWith('/api/'))return respondJson(res,503,{error:'The server could not verify your session. Please retry.'});
    res.writeHead(503);
    res.end('The server could not verify your session. Please retry.');
  });
});
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
(async()=>{
  if(staging)await pool.query('CREATE SCHEMA IF NOT EXISTS '+schema);
  await storage.initialize();
  await pool.query(`CREATE TABLE IF NOT EXISTS snagging_session (
    token_hash text PRIMARY KEY,
    username text NOT NULL,
    role text NOT NULL,
    legacy boolean NOT NULL DEFAULT false,
    credential_version text NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS snagging_session_expiry_idx ON snagging_session(expires_at)');
  const referenceMap=Object.fromEntries(Array.from({length:73},(_,i)=>['New BOQ - '+(i+1),'Signed BOQ - '+(i+364)]));
  const migration=await storage.migrateBoqReferences(referenceMap);
  if(migration.itemCount||migration.catalogCount)console.log('BOQ reference migration applied',JSON.stringify(migration));
  const priceSync=await storage.synchronizeBoqPrices();
  console.log('Approved ABFM BOQ price synchronization',JSON.stringify(priceSync));
  const budgetSync=await storage.synchronizeVendorBudgets();
  console.log('Approved vendor budget synchronization',JSON.stringify(budgetSync));

})().then(()=>{
  server.listen(port,host,()=>console.log('ABFM Snagging server listening on port '+server.address().port));
}).catch(error=>{
  console.error('Unable to initialize PostgreSQL storage',error.code||error.name);
  pool.end().finally(()=>{process.exitCode=1;});
});

