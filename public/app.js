'use strict';
const $ = id => document.getElementById(id);
const operationsMode=document.body.classList.contains('operations-page');
const caseStatePath=operationsMode?'/api/operations-state':'/api/state';
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const steps = ['Received','Inspection Assigned','Snags Confirmed','RFQ Issued','Quote Received','CS Approval','Client Submission','Client Approval','Authorized','In Progress','Reinspection','Closed'];
const suppliers = ['Rahati Bayti','Guardian'];
const money = n => new Intl.NumberFormat('en-AE',{style:'currency',currency:'AED'}).format(n);
const amount = (price, quantity) => Math.round(price * quantity * 100) / 100;
const duration = subtotal => subtotal < 25500 ? 6 : subtotal <= 42500 ? 10 : null;
const total = c => c.snags.reduce((sum,s) => sum+Math.round(amount(s.rate,s.qty)*100),0)/100;
const storeKey = 'abfm-snagging-demo-1';
const catalogKey='abfm-boq-rate-card-v1';
let cases=[],catalog=null,selected,revision=null;
let writePending=false,formEdited=false,casePage=0;
let renderedCasePageSize=0;
const markedForDeletion=new Set();
const log = (c, event) => c.history.unshift({event, time:new Date().toISOString()});
const caseLabel=c=>[c.id,c.tenantName,c.building].filter(Boolean).join(' · ');
const move = (c, step) => { c.step=step; log(c,steps[step]); };

function deviceRecords(){
  return {cases:JSON.parse(localStorage.getItem(storeKey)||'[]'),catalog:JSON.parse(localStorage.getItem(catalogKey)||'null')};
}
async function stateRequest(path,method='GET',body){
  if(path==='/api/state')path=caseStatePath;
  else if(path.startsWith('/api/state?'))path=caseStatePath+path.slice('/api/state'.length);
  if(method==='GET'&&path.includes('view=cases'))path+='&media=links';
  if(method==='PUT'&&body&&['/api/state','/api/operations-state','/api/case-metadata','/api/boq-correction-review','/api/delete-cases'].includes(path))body={...body,caseView:true,selectedCaseId:selected};
  const response=await fetch(path,{method,cache:'no-store',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const result=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(Error(result?.error||'The server did not confirm the save. Try again.'),{status:response.status});
  if((!result?.state&&!result?.unchanged)||!Number.isSafeInteger(result?.revision))throw Error('The server returned an incomplete response.');
  return result;
}
let savedSnapshot=null;
// Replay case edits only when their original server versions are still current.
function mergeCaseSave(base,data,latest){
  const local=new Map(data.cases.map(c=>[c.id,c]));
  const remote=new Map(latest.cases.map(c=>[c.id,c]));
  const catalogJSON=JSON.stringify(data.catalog);
  if(catalogJSON!==base.catalog||JSON.stringify(latest.catalog)!==base.catalog)return null;
  for(const id of base.cases.keys())if(!local.has(id))return null;
  for(const record of data.cases){
    const original=base.cases.get(record.id);
    if(JSON.stringify(record)===original)continue;
    if(JSON.stringify(remote.get(record.id))!==original)return null;
    remote.set(record.id,record);
  }
  return {...latest,cases:[...remote.values()]};
}
function snapshotOf(state){
  return {cases:new Map(state.cases.map(c=>[c.id,JSON.stringify(c)])),catalog:JSON.stringify(state.catalog)};
}
function stateSaveBody(path,revision,state,base){
  if(!['/api/state','/api/operations-state'].includes(path)||!base)return {revision,state};
  const changed=[],ids=new Set(state.cases.map(c=>c.id));
  if([...base.cases.keys()].some(id=>!ids.has(id)))throw Error('Use the case deletion control to remove records.');
  for(const record of state.cases){
    const original=base.cases.get(record.id);
    if(JSON.stringify(record)===original)continue;
    if(record.summaryOnly)throw Error('Open the case before editing its details.');
    const prior=original?JSON.parse(original):null;
    // An inspection addition needs only the new line and its activity entry.
    if(prior?.step===1&&record.snags.length===prior.snags.length+1&&
       record.history.length===prior.history.length+1){
      const restored={...record,snags:record.snags.slice(0,-1),history:record.history.slice(1)};
      if(JSON.stringify(restored)===original){
        changed.push({id:record.id,appendInspection:{line:record.snags.at(-1),activity:record.history[0]}});
        continue;
      }
    }
    const snags=record.snags.map((line,i)=>prior?.snags?.[i]&&JSON.stringify(line)===JSON.stringify(prior.snags[i])?i:line);
    changed.push({...record,snags});
  }
  return {revision,changed,...(JSON.stringify(state.catalog)===base.catalog?{}:{catalog:state.catalog})};
}
function acceptState(result,redraw=true){
  savedSnapshot=snapshotOf(result.state);
  const existing=new Map(cases.map(item=>[item.id,item]));
  cases=result.state.cases.map(item=>{
    const local=existing.get(item.id);
    if(!local)return item;
    for(const key of Object.keys(local))if(!Object.hasOwn(item,key))delete local[key];
    return Object.assign(local,item);
  });
  catalog=result.state.catalog;
  if(revision===null&&operationsMode&&typeof window!=='undefined'&&window.location?.hash){
    const linked=new URLSearchParams(window.location.hash.slice(1)).get('case');
    if(linked&&cases.some(item=>item.id===linked)){
      selected=linked;
      if($('caseSearch'))$('caseSearch').value=linked;
    }
  }
  revision=result.revision;
  if(selected&&!cases.some(c=>c.id===selected))selected=undefined;
  if(redraw){formEdited=false;render();}
}
async function save(path='/api/state',data={cases,catalog},redraw=true){
  if(revision===null)throw Error('Load the online records before saving.');
  if(writePending)throw Error('Another save is in progress. Try again.');
  writePending=true;
  try{
    let result;
    try{
      result=await stateRequest(path,'PUT',stateSaveBody(path,revision,data,savedSnapshot));
    }catch(error){
      if(error.status!==409||path!=='/api/state'||!savedSnapshot)throw error;
      const latest=await stateRequest(path+'?view=cases&case='+encodeURIComponent(selected||''));
      if(latest.revision===revision)throw error;
      const merged=mergeCaseSave(savedSnapshot,data,latest.state);
      if(!merged)throw Error('The same case or its BOQ changed. Keep a copy of your edits, then select Refresh live records and review the latest version before submitting.');
      result=await stateRequest(path,'PUT',stateSaveBody(path,latest.revision,merged,snapshotOf(latest.state)));
    }
    // Keep only the selected full record after a write; the next list request is compact.
    acceptState(compactWriteResult(result),redraw);
    const failed=(result.notifications||[]).filter(item=>item.status!=='sent');
    $('syncStatus').textContent=result.alreadySaved?'The previous inspection save was already committed. Review the saved item before adding another.':failed.length
      ?'Saved to the server. Email notification needs attention: '+failed.map(item=>item.event.replaceAll('-',' ')).join(', ')+'.'
      :'Saved to the server.';
  }finally{writePending=false;}
}
function compactWriteResult(result){
  if(!result.state||result.caseView)return result;
  return {...result,state:{...result.state,cases:result.state.cases.map(c=>c.id===selected?c:caseSummary(c))}};
}
function caseSummary(c){
  const keys=['id','reference','tenantName','building','site','client','contact','request','quotationReference','inspection','reinstatement','order','ordered','step'];
  return {...Object.fromEntries(keys.filter(k=>typeof c[k]==='string'||typeof c[k]==='number').map(k=>[k,c[k]])),summaryOnly:true,searchTerms:[...(c.snags||[]).flatMap(s=>[s.ref,s.description,s.notes]),...(c.bids||[]).flatMap(b=>[b.reference,b.supplier]),...(c.history||[]).map(h=>h.event)].filter(v=>typeof v==='string').join(' ')};
}
let refreshPending=false,detailRequest=0;
async function openCaseDetails(id){
  const token=++detailRequest;
  try{
    const result=await stateRequest('/api/state?view=cases&case='+encodeURIComponent(id));
    if(token!==detailRequest||selected!==id||writePending)return;
    if(result.revision<revision)return;
    acceptState(result);
  }catch(error){
    if(token===detailRequest&&selected===id){
      $('detail').innerHTML='<article><p class="error">'+e(error.message)+'</p><button id="retryCase">Retry loading case</button></article>';
      $('retryCase').onclick=()=>openCaseDetails(id);
    }
  }
}
async function refreshState(force=false){
  if(writePending||refreshPending)return;
  refreshPending=true;
  try{
    const result=await stateRequest('/api/state?view=cases'+(selected?'&case='+encodeURIComponent(selected):'')+(!force&&revision!==null?'&revision='+revision:''));
    if(!result.unchanged&&!writePending&&(force||revision===null||result.revision>revision))acceptState(result);
    $('syncStatus').textContent='Connected to the server.';
  }finally{refreshPending=false;}
}
async function startOnline(){
  const status=$('syncStatus'), migrate=$('migrateDevice'), refresh=$('refreshCases');
  $('new').disabled=true;
  $('boqFile').disabled=true;
  let local=null;
  try{local=deviceRecords();}
  catch{status.textContent='This browser has local data that could not be read. Keep it intact for recovery.';}
  migrate.hidden=operationsMode;
  migrate.onclick=async ()=>{
    migrate.disabled=true;
    try{
      if(!local)throw Error('This browser could not read its stored records. Keep the original browser profile and its site data intact.');
      if(!local.cases.length&&!local.catalog?.length){
        status.textContent='No older records were found in this browser. Open this page on the desktop browser that contains the original records.';
        return;
      }
      await refreshState();
      await save('/api/migration',local);
      status.textContent='Migration verified against the server response. The browser copy was preserved.';
    }catch(error){status.textContent=error.message;}
    finally{migrate.disabled=false;}
  };
  refresh.onclick=async ()=>{
    try{await refreshState(true);}
    catch(error){status.textContent=error.message;}
  };
  try{await refreshState();}
  catch(error){status.textContent=error.message;}
  document.addEventListener('input',event=>{if(event.target.closest('form'))formEdited=true;});
  setInterval(()=>{
    if(!document.hidden&&!formEdited&&!writePending&&!document.querySelector('dialog[open]'))refreshState().catch(error=>{status.textContent=error.message;});
  },20000);
}
const field = (name,label,type='text',attrs='') => '<label>'+label+'<input name="'+name+'" type="'+type+'" required '+attrs+'></label>';
const optionalField=(name,label,type='text',attrs='')=>'<label>'+label+'<input name="'+name+'" type="'+type+'" '+attrs+'></label>';
const options = items => items.map(v=>'<option>'+escape(v)+'</option>').join('');
const select = (name,label,items) => '<label>'+label+'<select name="'+name+'">'+options(items)+'</select></label>';
const form = (id, fields, action) => '<form id="'+id+'">'+fields+'<button>'+action+'</button></form>';
const button = (id,label) => '<button type="button" id="'+id+'">'+label+'</button>';
const e = escape;
function bind(id, handler) {
  const element=$(id);
  if (!element) return;
  const event=element.tagName==='FORM'?'submit':'click';
  let saving = false;
  element.addEventListener(event, async ev=>{
    ev.preventDefault();
    if(saving)return;
    saving=true;
    const originalCases=cases.slice();
    const snapshot=JSON.parse(JSON.stringify(cases));
    const previousSelection=selected;
    const control=event==='submit'?element.querySelector('button[type="submit"],button:not([type])'):element;
    if(control)control.disabled=true;
    try { await handler(event==='submit'?Object.fromEntries(new FormData(element)):{}); await save(); }
    catch(error) {
      cases=originalCases.map((original,i)=>{
        for(const key of Object.keys(original))delete original[key];
        return Object.assign(original,snapshot[i]);
      });
      selected=previousSelection;
      formEdited=true; // Never let background polling replace a failed form.
      const alert=$('error');
      alert.textContent=error.name==='QuotaExceededError'?'Browser storage is full. Free space or use fewer photos before saving.':error.message;
      if(id==='snag'&&inspectionDraft(previousSelection))alert.textContent+=' Your inspection entry and compressed photo are retained in this tab. Retry when connected.';
      alert.scrollIntoView?.({block:'nearest'});
    }
    finally { saving=false; if(control)control.disabled=false; }
  });
}
const readDataUrl = file => new Promise((resolve,reject) => {
  const reader=new FileReader();
  reader.onload=()=>resolve(reader.result);
  reader.onerror=()=>reject(Error('Unable to read the photo.'));
  reader.readAsDataURL(file);
});
// All inspection evidence and signature uploads share this compression policy.
async function readPhoto(file) {
  if(!file?.size)throw Error('Attach a before or after photo as requested.');
  const supported=/^image\/(jpeg|png|webp)$/i.test(file.type) || (!file.type && /\.(jpe?g|png|webp)$/i.test(file.name));
  if(!supported)throw Error('Choose a JPEG, PNG or WebP photo.');
  if(file.size>25000000)throw Error('Choose a photo smaller than 25 MB.');
  const original=await readDataUrl(file);
  const image=new Image();
  image.src=original;
  try { await image.decode(); }
  catch { throw Error('This photo could not be opened. Choose another JPEG, PNG or WebP.'); }
  const longest=Math.max(image.naturalWidth,image.naturalHeight);
  if(!longest)throw Error('This photo has invalid dimensions.');
  const target=200000;
  const bytes=encoded=>Math.floor(encoded.slice(encoded.indexOf(',')+1).replace(/=+$/,'').length*3/4);
  // Already compact images retain their original detail and format.
  if(longest<=1600&&file.size<=target)return original;
  const canvas=document.createElement('canvas');
  const context=canvas.getContext('2d');
  if(!context)throw Error('Photo compression is unavailable in this browser.');
  for(const limit of [1600,1280,1024,800]){
    const scale=Math.min(1,limit/longest);
    canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
    context.fillStyle='#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    for(const quality of [.85,.75,.65,.55,.45]){
      const encoded=canvas.toDataURL('image/jpeg',quality);
      if(encoded.startsWith('data:image/jpeg;base64,')&&bytes(encoded)<=target){
        return file.size<=bytes(encoded)&&longest<=1600?original:encoded;
      }
    }
  }
  throw Error('This photo could not be compressed to 250 KB. Choose a smaller photo.');
}

const isCaseMedia=src=>typeof src==='string'&&/^\/api\/(?:case|operations|supplier)-attachment\/SG-[A-Z0-9-]{1,40}\/[a-f0-9]{64}$/i.test(src);
const isPhotoSource=src=>typeof src==='string'&&(/^data:image\//.test(src)||isCaseMedia(src));
const photo = (src,label) => {
  if(!src)return '';
  const linked=isCaseMedia(src);
  return '<figure>'+(linked?'<a target="_blank" rel="noopener" href="'+e(src)+'" aria-label="Open original '+e(label)+' photo">':'')+
    '<img loading="lazy" decoding="async" src="'+e(linked?src+'/preview':src)+'" '+(linked?'data-original-src="'+e(src)+'"':'')+' alt="'+e(label)+'">'+(linked?'</a>':'')+
    '<figcaption>'+e(label)+'</figcaption></figure>';
};
async function originalImage(img){
  if(!img?.dataset?.originalSrc)return img;
  const full=new Image();full.alt=img.alt;full.src=img.dataset.originalSrc;await full.decode();return full;
}
async function mediaDataUrl(source){
  if(!isCaseMedia(source))return source;
  const response=await fetch(source,{credentials:'same-origin'});
  if(!response.ok)throw Error('The original photo could not be loaded. Retry the export.');
  return readDataUrl(await response.blob());
}
async function printFullPhotos(){
  try{
    const scope=document.querySelector('dialog[open]')||document;
    for(const img of scope.querySelectorAll('img[data-original-src]')){
      img.src=img.dataset.originalSrc;img.loading='eager';await img.decode();
    }
    await Promise.all([...scope.querySelectorAll('img')].map(img=>img.decode()));
    window.print();
  }catch(error){window.alert('The report photos could not be loaded. Retry printing.');}
}
const inspectionDrafts=new Map();
const draftKey=id=>'abfm-inspection-draft-v2:'+caseStatePath+':'+id;
function inspectionDraft(id){
  if(!id)return null;
  try{return inspectionDrafts.get(id)||JSON.parse(sessionStorage.getItem(draftKey(id))||'null');}
  catch{return inspectionDrafts.get(id)||null;}
}
function storeInspectionDraft(id,draft){
  inspectionDrafts.set(id,draft);
  try{sessionStorage.setItem(draftKey(id),JSON.stringify(draft));}catch{} // Memory fallback when storage is disabled/full.
}
function clearInspectionDraft(id){
  inspectionDrafts.delete(id);
  try{sessionStorage.removeItem(draftKey(id));}catch{}
}
function restoreInspectionDraft(c,fields,setScopeType,applyScope){
  const draft=inspectionDraft(c.id);if(!draft)return;
  if(c.history.some(h=>h.operationId===draft.operationId)){clearInspectionDraft(c.id);return;}
  if(c.step!==1)return;
  for(const [key,value] of Object.entries(draft.fields||{}))if(fields[key]&&typeof value==='string')fields[key].value=value;
  setScopeType();
  if(draft.fields.scopeType==='BOQ item')applyScope((catalog||[]).find(line=>line.ref===draft.fields.scopeMatch));
  if(draft.fields.unit&&fields.unit)fields.unit.value=draft.fields.unit;
  const status=$('error');if(status)status.textContent='An unsaved inspection entry is retained in this tab. '+(draft.before?'The compressed photo is retained. ':'')+'Review and select Add confirmed snag to retry.';
  formEdited=true;
}
const upload = (name,label) => '<div class="photo-input-options"><label>'+e(label)+' · Upload from device<input type="file" name="'+e(name)+'" accept="image/jpeg,image/png,image/webp"></label><label>'+e(label)+' · Take photo<input type="file" name="'+e(name)+'Camera" accept="image/jpeg,image/png,image/webp" capture="environment"></label></div>';
const selectedPhoto = (values,name) => values[name+'Camera']?.size ? values[name+'Camera'] : values[name];
const rows = (head,data) => '<div class="wide"><table><thead><tr>'+head.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+data.map(r=>'<tr>'+r.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';

function caseRows(headings,data,rateEntry=false){
  const headers=headings.map(label=>'<th scope="col" role="columnheader">'+e(label)+'</th>').join('');
  const body=data.map(row=>'<tr role="row">'+row.map((value,index)=>
    '<td role="cell"><span class="case-field-label" aria-hidden="true">'+e(headings[index])+'</span>'+value+'</td>'
  ).join('')+'</tr>').join('');
  return '<div class="wide case-data'+(rateEntry?' supplier-quote-lines':'')+'"><table role="table"'+
    (rateEntry?' class="supplier-rate-table"':'')+'><thead role="rowgroup"><tr role="row">'+headers+
    '</tr></thead><tbody role="rowgroup">'+body+'</tbody></table></div>';
}
const activeBoq=()=>catalog||[];
const cents = value => Math.round(value * 100);
const readRate = value => {
  const normalized = String(value ?? '').trim().replace(/^AED\s*/i,'').replace(/,/g,'');
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const rate = Number(normalized);
  return Number.isFinite(rate) && rate <= 100000000 ? cents(rate)/100 : null;
};
function readVendorBudget(value){
  const text=String(value??'').trim();
  const amounts=text.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)||[];
  return readRate(amounts.length>1?amounts.at(-1):text);
}
async function xlsxParts(file) {
  if (!file?.size || file.size > 5000000) throw Error('Choose an Excel workbook under 5 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const u16 = offset => view.getUint16(offset,true);
  const u32 = offset => view.getUint32(offset,true);
  let end = bytes.length - 22;
  while (end >= Math.max(0,bytes.length-65557) && u32(end)!==0x06054b50) end--;
  if (end<Math.max(0,bytes.length-65557)) throw Error('Choose the consolidated .xlsx workbook.');
  const count=u16(end+10);
  let offset=u32(end+16);
  const parts=new Map();
  for (let i=0;i<count;i++) {
    if(u32(offset)!==0x02014b50) throw Error('The workbook ZIP directory is invalid.');
    const method=u16(offset+10), size=u32(offset+20), outputSize=u32(offset+24);
    const nameLength=u16(offset+28), local=u32(offset+42);
    const name=new TextDecoder().decode(bytes.subarray(offset+46,offset+46+nameLength));
    offset+=46+nameLength+u16(offset+30)+u16(offset+32);
    if (!/^xl\/(?:worksheets\/sheet1|sharedStrings)\.xml$/.test(name)) continue;
    if (outputSize>5000000 || u32(local)!==0x04034b50 || ![0,8].includes(method)) throw Error('Unsupported workbook format.');
    const start=local+30+u16(local+26)+u16(local+28);
    const compressed=bytes.slice(start,start+size);
    const stream=new Blob([compressed]).stream();
    const buffer=method===0?compressed:await new Response(stream.pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    parts.set(name,new DOMParser().parseFromString(new TextDecoder().decode(buffer),'application/xml'));
  }
  return parts;
}
async function importBoq(file) {
  const parts=await xlsxParts(file);
  const sheet=parts.get('xl/worksheets/sheet1.xml');
  const nodes=(root,tag)=>Array.from(root?.getElementsByTagNameNS('*',tag)||[]);
  const strings=nodes(parts.get('xl/sharedStrings.xml'),'si').map(item=>nodes(item,'t').map(t=>t.textContent).join(''));
  const sheetRows=nodes(sheet,'row').map(row=>Object.fromEntries(nodes(row,'c').map(cell=>{
    const raw=nodes(cell,'v')[0]?.textContent??'';
    const type=cell.getAttribute('t');
    return [cell.getAttribute('r').replace(/\d+$/,''),type==='s'?strings[Number(raw)]:type==='inlineStr'?nodes(cell,'t').map(t=>t.textContent).join(''):raw];
  })));
  const header=Object.fromEntries(Object.entries(sheetRows.shift()||{}).map(([key,value])=>[value.trim(),key]));
  for(const name of ['ABFM Ref.','ABFM BOQ Description','Vendor Budget','ABFM BOQ Price','BOQ Source']) {
    if(!header[name])throw Error('The consolidated workbook is missing '+name+'.');
  }
  const serialHeader=header['S.N']||header['S.N.']||header['BOQ S.N.']||header['Serial No.']||header['Serial Number'];
  const catalog=[], seen=new Set();
  for(const row of sheetRows){
    const value=name=>String(row[header[name]]??'').trim();
    const ref=value('ABFM Ref.'), description=value('ABFM BOQ Description'), source=value('BOQ Source');
    if(!ref && !description)continue;
    if (!ref || !description || !['Existing BOQ','New BOQ','Signed BOQ'].includes(source))throw Error('A BOQ row is missing its reference, description, or source.');
    const qualified=ref.startsWith(source+' - ')?ref:source+' - '+ref;
    if(seen.has(qualified))throw Error('Duplicate BOQ reference: '+qualified);
    seen.add(qualified);
    catalog.push({ref:qualified,serial:serialHeader?String(row[serialHeader]??'').trim():'',description,unit:value('Unit'),budget:readVendorBudget(value('Vendor Budget')),rate:readRate(value('ABFM BOQ Price'))});
  }
  if(!catalog.length || !catalog.some(line=>line.rate!==null&&line.budget!==null))throw Error('The workbook contains no usable rate pairs.');
  return catalog;
}
const validSellRate = (snag, vendorRate) => Number.isFinite(snag.rate) && Number.isFinite(vendorRate) && cents(snag.rate)>cents(vendorRate);
function boqLines(c) {
  return c.snags.map((snag,index)=>({snag,index})).filter(({snag})=>snag.source!=='Non-BOQ'&&!String(snag.ref||'').startsWith('NBOQ-'));
}
function approvedClientBoqRate(line){if(catalog==null)return line.rate;const matches=activeBoq().filter(item=>item.ref===line.ref);return matches.length===1&&Number.isFinite(matches[0].rate)?matches[0].rate:null;}
function rahatiClientRates(lines,actual,proposed){return lines.map((line,i)=>isNonBoq(line)?(proposed[i]??null):approvedClientBoqRate(line));}
function rahatiActualDocumentRates(lines,actual,proposed){return lines.map((line,i)=>actual[i]);}
function customerPrice(bid,index) {const rate=bid?.customerRates?.[index];return Number.isFinite(rate)?rate:null;}
function isNonBoq(snag){return snag.source==='Non-BOQ'||String(snag.ref||'').startsWith('NBOQ-');}
function quotationScopeAligned(lines,bid) {
  if(!bid||!Array.isArray(bid.rates)||!lines.length||bid.rates.length!==lines.length||!Number.isFinite(bid.total)||!lines.every((line,i)=>Number.isFinite(line.qty)&&line.qty>0&&Number.isFinite(bid.rates[i])&&bid.rates[i]>=0))return false;
  if(bid.scope&&(!Array.isArray(bid.scope)||bid.scope.length!==lines.length||lines.some((line,i)=>['ref','qty','unit'].some(key=>line[key]!==bid.scope[i]?.[key]))))return false;
  return lines.reduce((sum,line,i)=>sum+cents(amount(bid.rates[i],line.qty)),0)===cents(bid.total);
}
function currentRahatiBid(c) {
  const awarded=c.bids?.[c.awardedBid];
  return awarded?.supplier==='Rahati Bayti'?awarded:c.bids?.findLast(bid=>bid.supplier==='Rahati Bayti');
}
function budgetUplift(c,bid) {
  if(!quotationScopeAligned(c.snags,bid)||
    !c.snags.every((snag,index)=>Number.isFinite(snag.qty)&&snag.qty>0&&Number.isFinite(bid.rates[index])&&
      (isNonBoq(snag)&&bid.supplier==='Rahati Bayti'?Number.isFinite(customerPrice(bid,index)):Number.isFinite(snag.rate))))return null;
  const budget=c.snags.reduce((sum,snag,index)=>sum+cents(amount(bid.rates[index],snag.qty)),0);
  const sellingRates=bid.supplier==='Rahati Bayti'?rahatiClientRates(c.snags,bid.rates,bid.customerRates||[]):c.snags.map(s=>s.rate);
  if(!sellingRates.every(Number.isFinite))return null;
  const selling=c.snags.reduce((sum,snag,index)=>sum+cents(amount(sellingRates[index],snag.qty)),0);
  if(!Number.isSafeInteger(budget)||!Number.isSafeInteger(selling)||selling<0||budget<0)return null;
  return {budget,selling,meets:budget===0||BigInt(selling)*1000n>=BigInt(budget)*(bid.supplier==='Rahati Bayti'?1211n:1210n),applicable:true};
}
function quotationAllowed(c,bid) {
  return Boolean(bid&&c.snags.length&&c.snags.every(snag=>Number.isFinite(snag.rate))&&(bid.supplier==='Rahati Bayti'?budgetUplift(c,bid)!==null:budgetUplift(c,bid)?.meets));
}
const priceGateMessage = 'Check the quotation rates and quantities. Approved ABFM BOQ prices apply to BOQ lines; Rahati proposed customer prices apply to Non-BOQ lines.';
const changedRate = (snag, vendorRate) => Number.isFinite(snag.budget) && cents(snag.budget)!==cents(vendorRate);
function suggestedClientPrice(actual) {
  return Number.isFinite(actual)?(Math.ceil(cents(actual)*13/10)/100).toFixed(2):'';
}
// A suggestion is only live until the user edits it or it is saved.
// Explicitly cleared manual fields stay blank until the user enters a price.
function retainClientRate(field,value) {
  if(!field)return;
  field.value=value??'';
  markClientRateManual(field);
}
function markClientRateManual(field) {
  if(!field)return;
  delete field.dataset.suggested;
  field.dataset.manualClientRate='true';
}
function suggestClientRate(field,actual) {
  if(!field||field.dataset.manualClientRate==='true'||(field.value!==''&&field.dataset.suggested!=='true'))return;
  field.value=suggestedClientPrice(actual);
  field.dataset.suggested='true';
}
function rahatiBudgetNotice(c,rates,budgets,customerRates=[]) {
  let actual=0, selling=0;
  for(const [i,line] of c.snags.entries()){
    const price=isNonBoq(line)?customerRates[i]:approvedClientBoqRate(line);
    if(!Number.isFinite(price)||!Number.isFinite(rates[i]))return {text:'Enter all actual costs and client prices to check the minimum 21.1% uplift target.',over:false};
    actual+=cents(amount(rates[i],line.qty));
    selling+=cents(amount(price,line.qty));
  }
  const required=Math.ceil(actual*1211/1000), shortfall=required-selling;
  const uplift=actual>0?((selling/actual-1)*100).toFixed(2)+'%':(selling>=0?'Not applicable (zero actual cost)':'—');
  const message='Rahati actual quotation '+money(actual/100)+' · Rahati client quotation '+money(selling/100)+' · Current uplift: '+uplift+' · Minimum 21.1% uplift target: '+money(required/100)+' before VAT. ';
  return {text:message+(shortfall>0?'Below minimum 21.1% uplift by '+money(shortfall/100)+'. Review vendor rates, non-BOQ actual costs and non-BOQ client prices before submission.':'Minimum 21.1% uplift target achieved.'),over:shortfall>0};
}
function vendorBudget(snag,catalog) {
  if(isNonBoq(snag))return null;
  const budget=catalog.find(line=>line.ref===snag.ref)?.budget;
  return Number.isFinite(budget)?budget:null;
}
const lineKey = (s,i) => i+':'+s.ref;
function boqSerial(line,index){
  if(isNonBoq(line))return String(index+1);
  const imported=activeBoq().find(item=>item.ref===line.ref);
  return String(line.serial||imported?.serial||index+1);
}
function recordBid(c,supplier,reference,rates,customerRates=[]) {
  if(c.boqCorrection?.status==='pending')throw Error('Review the pending BOQ correction first.');
  if(!suppliers.includes(supplier)||typeof reference!=='string'||!reference.trim()||rates.length!==c.snags.length||rates.some(rate=>rate===null))throw Error('Enter a quotation reference and an actual cost for every line.');
  if(supplier==='Rahati Bayti')for(const [index,snag] of c.snags.entries())if(isNonBoq(snag)&&(!Number.isFinite(customerRates[index])||customerRates[index]<0))throw Error('Enter Rahati’s proposed customer price for '+snag.ref+'.');
  if(supplier==='Rahati Bayti')for(const snag of c.snags)snag.budget=vendorBudget(snag,activeBoq());
  const bidTotal=c.snags.reduce((sum,s,i)=>sum+Math.round(amount(rates[i],s.qty)*100),0)/100;
  c.bids.push({supplier,reference:reference.trim(),rates,customerRates,total:bidTotal});
  log(c,'Quotation '+reference.trim()+' from '+supplier);move(c,4);
}


function dpwQuotationWorkbookData(c,tenant=false){
  const fields=quotationFields(c,tenant),count=tenant?4:8,rows=[],styleCells={};
  const merged=tenant?['B5:D5','A8:B10','A12:B13']:['C1:D1','C2:D2','C3:D3','C5:H5','A8:C10','A13:C14'];
  const put=(row,col,value,style)=>{
    rows[row-1]??=Array(count).fill('');
    rows[row-1][col-1]=value;
    if(style)styleCells[String.fromCharCode(64+col)+row]=style;
  };
  const label=(row,col,text)=>put(row,col,text,3);
  const value=(row,col,text)=>put(row,col,text||'',4);
  if(tenant){
    [['Client Name:',fields.client,'Ref. No.',fields.reference],
     ['Property Name:',fields.property,'Date',fields.date.split('-').reverse().join('/')],
     ['Works Location:',fields.location,'Task ID.',fields.task]].forEach((r,i)=>{
      label(i+1,1,r[0]);value(i+1,2,r[1]);label(i+1,3,r[2]);value(i+1,4,r[3]);
    });
    label(5,1,'Subject:');value(5,2,fields.subject);
    label(7,1,'Works Requirement:');value(8,1,fields.requirement);
    label(11,1,'Additional Information:');value(12,1,fields.additional);
    [['Quotation Validity:',fields.validity],['Materials Delivery Period:',fields.delivery],
     ['Works Completion Period:',fields.completion],['Warranty (as applicable):',fields.warranty],
     ['Urgency of Works:',fields.urgency],['Payment Terms:',fields.payment]].forEach(([name,val],i)=>{
       label(7+i,3,name);value(7+i,4,val);
    });
  }else{
    const left=(row,name,val)=>{label(row,1,name);value(row,3,val);};
    const right=(row,name,val)=>{label(row,7,name);value(row,8,val);};
    left(1,'Client Name:',fields.client);right(1,'Ref. No.',fields.reference);
    left(2,'Property Name:',fields.property);right(2,'Date',fields.date.split('-').reverse().join('/'));
    left(3,'Contact Person:',fields.contact);right(3,'Task ID.',fields.task);
    left(4,'Works Location:',fields.location);
    label(5,1,'Subject:');value(5,3,fields.subject);
    label(7,1,'Works Requirement:');right(7,'Quotation Validity:',fields.validity);
    value(8,1,fields.requirement);right(8,'Materials Delivery Period:',fields.delivery);
    right(9,'Works Completion Period:',fields.completion);right(10,'Warranty (as applicable):',fields.warranty);
    right(11,'Urgency of Works:',fields.urgency);right(12,'Payment Terms:',fields.payment);
    label(12,1,'Additional Information:');value(13,1,fields.additional);
  }
  const headerRow=15,headers=tenant?['SN','BOQ Ref Number','Description','Total']:['SN','BOQ Ref Number','Description','Unit','Qty','Unit Price','SubTotal','Total'];
  rows[headerRow-1]=headers;
  for(let col=1;col<=count;col++)styleCells[String.fromCharCode(64+col)+headerRow]=1;
  c.snags.forEach((snag,index)=>{
    const lineTotal=Math.round(amount(snag.rate,snag.qty)*100)/100,row=headerRow+index+1;
    rows[row-1]=tenant?[index+1,snag.ref,snag.description,lineTotal]:[index+1,snag.ref,snag.description,snag.unit,snag.qty,snag.rate,lineTotal,lineTotal];
    for(let col=1;col<=count;col++)styleCells[String.fromCharCode(64+col)+row]=col===1||(!tenant&&col===5)||col>=(tenant?4:6)?2:4;
  });
  const firstTotal=headerRow+c.snags.length+1,subtotal=total(c),vat=amount(subtotal,.05);
  const totals=[['Total Value',subtotal],['Discount (if applicable)',0],['Total after Discount',subtotal],['5% Value Added Tax (VAT)',vat],['Grand Total, inclusive of VAT',subtotal+vat]];
  totals.forEach(([name,number],offset)=>{
    const row=firstTotal+offset;
    rows[row-1]=tenant?[name,'','',number]:[name,'','','','','','',number];
    styleCells['A'+row]=3;styleCells[(tenant?'D':'H')+row]=offset===4?6:2;
    merged.push('A'+row+':'+(tenant?'C':'G')+row);
  });
  const remarks=firstTotal+totals.length+1;
  label(remarks,1,'Remarks:');value(remarks+1,1,fields.remarks);
  rows[remarks-1]??=Array(count).fill('');rows[remarks]??=Array(count).fill('');
  for(let col=1;col<=count;col++)styleCells[String.fromCharCode(64+col)+remarks]=3;
  merged.push('A'+(remarks+1)+':'+String.fromCharCode(64+count)+(remarks+1));
  const signRow=remarks+3,split=tenant?2:4;
  put(signRow,1,'Al Bonian FM Representative',3);put(signRow,split+1,'Authorized Signatory',3);
  put(signRow+1,1,'Signature: __________________    Date: __________',4);
  put(signRow+1,split+1,'Signature: __________________    Date: __________',4);
  merged.push('A'+signRow+':'+String.fromCharCode(64+split)+signRow,
    String.fromCharCode(65+split)+signRow+':'+String.fromCharCode(64+count)+signRow,
    'A'+(signRow+1)+':'+String.fromCharCode(64+split)+(signRow+1),
    String.fromCharCode(65+split)+(signRow+1)+':'+String.fromCharCode(64+count)+(signRow+1));
  const width=tenant?[5.5,18,53,24]:[3.71,8.14,40.57,5.57,4.29,21.57,9.71,29.14];
  const logo=globalThis.brand?.abfm,pictures=[];
  if(/^data:image\/(?:jpeg|png);base64,/.test(logo||''))pictures.push({row:0,column:0,source:logo});
  rows.unshift(Array(count).fill(''));
  const shiftedStyles={};
  for(const [cell,style] of Object.entries(styleCells)){
    const match=cell.match(/^([A-Z]+)(\d+)$/);
    shiftedStyles[match[1]+(Number(match[2])+1)]=style;
  }
  const shiftedMerges=merged.map(range=>range.replace(/([A-Z]+)(\d+)/g,(_,col,row)=>col+(Number(row)+1)));
  return {template:'dpw',lines:rows.map(row=>row||Array(count).fill('')),width,merged:shiftedMerges,styleCells:shiftedStyles,pictures,classNames:new Set()};
}
async function quoteWorkbookData(sheet) {
  const heading=sheet.querySelector('h2').textContent.trim();
  const lines=[[heading]],pictures=[],classNames=new Set();
  const rahati=sheet.classList.contains('rahati-sheet');
  const append=(values,format)=>{lines.push(values);if(format)classNames.add(lines.length);return lines.length-1;};
  for(const node of sheet.querySelectorAll('.quote-meta dt,.quote-subject dt,.quote-terms dt'))append([node.textContent.trim(),node.nextElementSibling.textContent.trim()]);
  for(const node of sheet.querySelectorAll('.rahati-identifiers strong,.rahati-quote-top'))append([node.innerText.trim()]);
  for(const node of sheet.querySelectorAll('.rahati-meta > div'))append(Array.from(node.children,child=>child.textContent.trim()));
  const numericColumns=/^(?:#|sn|qty|unit\s*rate|unit\s*price|subtotal|total|amount)$/i;
  for(const table of sheet.querySelectorAll('table')){
    append([]);
    const totals=table.matches('.quote-totals,.rahati-totals');
    const headers=Array.from(table.tHead?.rows[0]?.cells||[],cell=>cell.textContent.trim());
    for(const row of table.rows){
      const header=row.parentElement.tagName==='THEAD';
      const rowPictures=[];
      const values=Array.from(row.cells,(cell,index)=>{
        const image=cell.querySelector('img');
        if(image){
          const source=image.dataset.originalSrc||image.getAttribute('src');
          if(isPhotoSource(source))rowPictures.push({column:index,source,description:headers[index]||'Quotation photo'});
          return '';
        }
        const text=cell.innerText.trim(),numeric=!header&&(totals?index===1:numericColumns.test(headers[index]||'')),clean=text.replace(/^AED\s*/i,'').replace(/,/g,'');
        return numeric&&/^\d+(?:\.\d+)?$/.test(clean)?Number(clean):text;
      });
      const targetRow=append(values,header||/^(?:Grand Total|Total Including VAT)/.test(String(values[0])));
      rowPictures.forEach(picture=>pictures.push({...picture,row:targetRow}));
    }
  }
  for(const node of sheet.querySelectorAll('.quote-remarks,.rahati-terms > div,.rahati-offer-terms,.rahati-scope-summary,.rahati-rfq,.rahati-vendor-details,.rahati-general-notes,.rahati-payment-grid section,.rahati-remarks'))append([node.innerText.trim()]);
  for(const block of sheet.querySelectorAll('.quote-signatures > div'))append([block.innerText.trim()]);
  if(rahati){
    const logo=sheet.querySelector('.rahati-heading img')?.getAttribute('src');
    if(/^data:image\/(?:jpeg|png);base64,/.test(logo||''))pictures.push({row:0,column:0,source:logo});
    const abfm=sheet.querySelector('.rahati-rfq img')?.getAttribute('src');
    const rfqRow=lines.findIndex(values=>String(values[0]||'').includes('Request For Quotation'));
    if(rfqRow>=0&&/^data:image\/(?:jpeg|png);base64,/.test(abfm||''))pictures.push({row:rfqRow,column:0,source:abfm});
    lines.unshift([]);
    const shifted=new Set([...classNames].map(row=>row+1));
    classNames.clear();shifted.forEach(row=>classNames.add(row));
  }
  for(const picture of pictures)picture.source=await mediaDataUrl(picture.source);
  return {lines,classNames,pictures,...(rahati?{template:'rahati',width:[8,34,24,12,14,16,18,18]}:{})};
}
function quotationZip(parts) {
  const encoder=new TextEncoder();
  const chunks=[], directory=[];
  const table=Array.from({length:256},(_,i)=>{
    for(let j=0;j<8;j++)i=(i>>>1)^((i&1)?0xedb88320:0);
    return i;
  });
  let position=0, directoryLength=0;
  for(const [path,content] of Object.entries(parts)){
    const name=encoder.encode(path);
    const bytes=typeof content==='string'?encoder.encode(content):content;
    let crc=0xffffffff;
    for(const byte of bytes)crc=(crc>>>8)^table[(crc^byte)&255];
    crc=(crc^0xffffffff)>>>0;
    const local=new Uint8Array(30+name.length);
    const entry=new Uint8Array(46+name.length);
    const l=new DataView(local.buffer), d=new DataView(entry.buffer);
    l.setUint32(0,0x04034b50,true);
    l.setUint16(4,20,true);
    l.setUint16(12,33,true);
    l.setUint32(14,crc,true);
    l.setUint32(18,bytes.length,true);
    l.setUint32(22,bytes.length,true);
    l.setUint16(26,name.length,true);
    local.set(name,30);
    d.setUint32(0,0x02014b50,true);
    d.setUint16(4,20,true);
    d.setUint16(6,20,true);
    d.setUint16(14,33,true);
    d.setUint32(16,crc,true);
    d.setUint32(20,bytes.length,true);
    d.setUint32(24,bytes.length,true);
    d.setUint16(28,name.length,true);
    d.setUint32(42,position,true);
    entry.set(name,46);
    chunks.push(local,bytes);
    directory.push(entry);
    position+=local.length+bytes.length;
    directoryLength+=entry.length;
  }
  const end=new Uint8Array(22), fields=new DataView(end.buffer);
  fields.setUint32(0,0x06054b50,true);
  fields.setUint16(8,directory.length,true);
  fields.setUint16(10,directory.length,true);
  fields.setUint32(12,directoryLength,true);
  fields.setUint32(16,position,true);
  return new Blob([...chunks,...directory,end],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}

async function rfqWorkbookData(dialog){
  const data={template:'rfq',sheetName:'RFQ',lines:[],pictures:[],width:[9,35,24,40,10,10],
    classNames:new Set(),merged:[],styleCells:{},rowHeights:{},breaks:[]};
  function row(values,style=0,height){
    const n=data.lines.push(Array.from({length:6},(_,i)=>values[i]??''));
    for(const [i] of data.width.entries())data.styleCells[String.fromCharCode(65+i)+n]=style;
    if(height)data.rowHeights[n]=height;
    return n;
  }
  function merge(n,left,right){data.merged.push(left+n+':'+right+n);}
  async function picture(img,n,column,maxWidth,maxHeight){
    if(!img)return;
    img=await originalImage(img);
    await img.decode();
    const scale=Math.min(maxWidth/img.naturalWidth,maxHeight/img.naturalHeight);
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale*2));
    canvas.height=Math.max(1,Math.round(img.naturalHeight*scale*2));
    canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
    data.pictures.push({row:n-1,column,source:canvas.toDataURL('image/png'),description:img.alt,
      cx:Math.round(canvas.width*9525/2),cy:Math.round(canvas.height*9525/2)});
  }
  for(const page of dialog.querySelectorAll('.inspection-sheet')){
    if(data.lines.length)data.breaks.push(data.lines.length);
    const title=row(['','',page.querySelector('h2').textContent],1,40);
    merge(title,'A','B');merge(title,'C','F');
    await picture(page.querySelector('.inspection-heading img'),title,0,64,48);
    const meta=[...page.querySelectorAll('.inspection-meta > div')];
    for(let i=0;i<meta.length;i+=2){
      const n=row([meta[i].innerText,'',meta[i+1]?.innerText],0,32);
      merge(n,'A','B');merge(n,'C','F');
    }
    row([...page.querySelectorAll('thead th')].map(cell=>cell.textContent),2,30);
    for(const tr of page.querySelectorAll('tbody tr')){
      const cells=[...tr.cells],scope=cells[3].innerText;
      const n=row([Number(cells[0].textContent),'',cells[2].textContent,scope,cells[4].textContent.trim()?Number(cells[4].textContent):'',cells[5].textContent],3,
        Math.min(409,Math.max(110,16*scope.split('\n').reduce((sum,line)=>sum+Math.max(1,Math.ceil(line.length/38)),0))));
      data.styleCells['D'+n]=4;
      await picture(cells[1].querySelector('img'),n,1,205,132);
    }
    for(const block of page.querySelectorAll('.inspection-rfq-notes p,.inspection-signatures > h3,.inspection-signatures > p')){
      const n=row([block.innerText],block.tagName==='H3'?5:0,Math.max(21,17*Math.ceil(block.innerText.length/90)));
      merge(n,'A','F');
    }
    const signers=[...page.querySelectorAll('.inspection-signature-grid > div')];
    if(signers.length){
      const n=row([signers[0].innerText,'',signers[1]?.innerText],4,82);
      merge(n,'A','B');merge(n,'C','F');
    }
  }
  return data;
}
function rfqExcelStyles(ns){
  const font=(size,bold)=>'<font>'+(bold?'<b/>':'')+'<sz val="'+size+'"/><name val="Arial"/></font>';
  const xf=(fontId,fillId,borderId,align)=>'<xf xfId="0" fontId="'+fontId+'" fillId="'+fillId+'" borderId="'+borderId+'" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="'+align+'" vertical="center" wrapText="1"/></xf>';
  const edge=name=>'<'+name+' style="thin"><color rgb="FF333333"/></'+name+'>';
  return '<styleSheet xmlns="'+ns+'"><fonts count="3">'+font(10,false)+font(14,true)+font(10,true)+'</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFC000"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border/><border>'+['left','right','top','bottom'].map(edge).join('')+'<diagonal/></border></borders><cellStyleXfs count="1"><xf fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6">'+[xf(0,0,0,'left'),xf(1,0,0,'center'),xf(2,2,1,'center'),xf(0,0,1,'center'),xf(0,0,1,'left'),xf(2,0,0,'left')].join('')+'</cellXfs></styleSheet>';
}
async function rahatiWorkbookData(sheet){
  const data={template:'rahati-reference',sheetName:'Quotation',lines:[],pictures:[],width:[6,35,23,8,9,17,19],classNames:new Set(),merged:[],styleCells:{},rowHeights:{}};
  const str=node=>(node?.innerText||node?.textContent||'').trim();
  function row(values,style=0,height=20){
    const n=data.lines.push(Array.from({length:7},(_,i)=>values[i]??''));
    for(let i=0;i<7;i++)data.styleCells[String.fromCharCode(65+i)+n]=style;
    data.rowHeights[n]=height;return n;
  }
  function merge(n,a,b){data.merged.push(a+n+':'+b+n);}
  function full(value,style=0,height=20){const n=row([value],style,height);merge(n,'A','G');return n;}
  async function pic(img,n,column,w,h){
    if(!img)return;
    img=await originalImage(img);
    await img.decode();
    if(!img.naturalWidth||!img.naturalHeight)throw Error('A quotation image could not be loaded.');
    const scale=Math.min(w/img.naturalWidth,h/img.naturalHeight);
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale*2));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale*2));
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
    data.pictures.push({row:n-1,column,source:canvas.toDataURL('image/png'),description:img.alt,cx:Math.round(canvas.width*9525/2),cy:Math.round(canvas.height*9525/2)});
  }
  const letter=sheet.querySelector('.rahati-letterhead');
  const n=row(['','',str(letter?.querySelector('.rahati-trn')),'','',str(letter?.querySelector('.rahati-company-details'))],4,64);
  merge(n,'A','B');merge(n,'C','E');merge(n,'F','G');await pic(letter?.querySelector('img'),n,0,155,52);
  full(str(sheet.querySelector('.rahati-reference-title'))||'QUOTATION',4,30);
  const refs=sheet.querySelectorAll('.rahati-reference-number strong');
  const refRow=row([str(refs[0]),'','','','',str(refs[1])],4,22);merge(refRow,'A','E');merge(refRow,'F','G');
  for(const block of sheet.querySelectorAll('.rahati-reference-meta > div:not(.rahati-reference-title):not(.rahati-reference-number)')){
    const children=block.children;const v=str(children[1]);
    const r=row([str(children[0]),'',v,'','','',str(children[2])],5,Math.max(24,14*Math.ceil(v.length/65)));
    merge(r,'A','B');merge(r,'C','F');
  }
  const rfq=sheet.querySelector('.rahati-rfq');const r=row(['','',str(rfq?.querySelector('div'))],4,34);merge(r,'A','B');merge(r,'C','G');await pic(rfq?.querySelector('img'),r,0,120,32);
  for(const node of sheet.children){
    if(node.matches('.rahati-reference-header'))continue;
    if(node.matches('h3')){full(str(node),1,22);continue;}
    if(node.matches('.rahati-scope-summary,.rahati-vendor-details,.rahati-general-notes,.rahati-remarks')){
      const v=str(node);full(v,0,Math.min(409,Math.max(22,14*v.split('\n').reduce((s,l)=>s+Math.max(1,Math.ceil(l.length/100)),0))));continue;
    }
    if(node.matches('.rahati-offer-terms')){
      for(const p of node.querySelectorAll('p'))full(str(p),6,19);continue;
    }
    if(node.matches('.rahati-payment-grid,.quote-signatures')){
      const blocks=[...node.children];const p=row([str(blocks[0]),'',str(blocks[1]),'','',str(blocks[2])],0,105);merge(p,'A','B');merge(p,'C','E');merge(p,'F','G');continue;
    }
    const table=node.matches('table')?node:node.querySelector('table');if(!table)continue;
    const items=node.matches('.rahati-items'),totals=table.matches('.rahati-totals'),technical=node.matches('.rahati-technical-table');
    for(const tr of table.rows){
      const cells=[...tr.cells],header=tr.parentElement.tagName==='THEAD',values=cells.map(str);
      if(items&&cells.length===7){
        const numeric=(v)=>{const s=v.replace(/^AED\s*/i,'').replace(/,/g,'');return /^\d+(?:\.\d+)?$/.test(s)?Number(s):v;};
        const p=row(header?values:[numeric(values[0]),values[1],'',values[3],numeric(values[4]),numeric(values[5]),numeric(values[6])],header?1:2,header?25:Math.min(409,Math.max(65,13*Math.ceil(values[1].length/34))));
        if(!header){data.styleCells['B'+p]=0;data.styleCells['F'+p]=data.styleCells['G'+p]=3;await pic(cells[2].querySelector('img'),p,2,145,79);}
      }else if(totals){
        const v=values[1].replace(/^AED\s*/i,'').replace(/,/g,'');const p=row([values[0],'','','','','',Number(v)],5,22);merge(p,'A','F');data.styleCells['G'+p]=3;
      }else if(technical&&cells.length===3){
        const p=row([values[0],values[1],'','',values[2]],header?1:0,header?23:Math.max(30,13*Math.max(Math.ceil(values[1].length/55),Math.ceil(values[2].length/45))));merge(p,'B','D');merge(p,'E','G');
      }else{
        const p=row([values[0],values[1],'',values[2],'',values[3]],header?1:0,35);merge(p,'B','C');merge(p,'D','E');merge(p,'F','G');
      }
    }
  }
  return data;
}
function rahatiReferenceExcelStyles(ns){
  const font=(extra='')=>'<font>'+extra+'<sz val="10"/><name val="Arial"/></font>';
  const fill=color=>'<fill><patternFill patternType="solid"><fgColor rgb="'+color+'"/><bgColor indexed="64"/></patternFill></fill>';
  const border='<border>'+['left','right','top','bottom'].map(x=>'<'+x+' style="thin"><color rgb="FF111111"/></'+x+'>').join('')+'<diagonal/></border>';
  const xf=(f,fill,align,num=0)=>'<xf xfId="0" fontId="'+f+'" fillId="'+fill+'" borderId="1" numFmtId="'+num+'" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyNumberFormat="1"><alignment horizontal="'+align+'" vertical="center" wrapText="1"/></xf>';
  return '<styleSheet xmlns="'+ns+'"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;AED &quot;#,##0.00"/></numFmts><fonts count="4">'+font()+font('<b/><color rgb="FFFFFFFF"/>')+font('<b/><i/>')+font('<b/>')+'</fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+fill('FF355B8C')+fill('FFE6E6E6')+'</fills><borders count="2"><border/>'+border+'</borders><cellStyleXfs count="1"><xf fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7">'+[xf(0,0,'left'),xf(1,2,'center'),xf(0,0,'center'),xf(2,0,'right',164),xf(3,0,'center'),xf(3,3,'center'),xf(2,0,'center')].join('')+'</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}
function financialExcelStyles(ns){return rahatiReferenceExcelStyles(ns).replace('FF355B8C','FF313342').replace('<cellXfs count="7">','<cellXfs count="8">').replace('</cellXfs>','<xf xfId="0" fontId="2" fillId="0" borderId="1" numFmtId="10" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf></cellXfs>');}
function buildQuotationWorkbook(data) {
  const xml=value=>e(String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,''));
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const relationships=entries=>'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+entries.map(([id,type,target])=>'<Relationship Id="rId'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/'+type+'" Target="'+target+'"/>').join('')+'</Relationships>';
  const parts={
    '_rels/.rels':relationships([[1,'officeDocument','xl/workbook.xml']]),
    'xl/_rels/workbook.xml.rels':relationships([[1,'worksheet','worksheets/sheet1.xml'],[2,'styles','styles.xml']]),
    'xl/workbook.xml':'<workbook xmlns="'+ns+'" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr showObjects="all"/><sheets><sheet name="'+xml(data.sheetName||'Quotation')+'" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/styles.xml':data.template==='inspection-client'?clientInspectionExcelStyles(ns):data.template==='financial'?financialExcelStyles(ns):data.template==='rahati-reference'?rahatiReferenceExcelStyles(ns):data.template==='rfq'?rfqExcelStyles(ns):data.template==='dpw'
      ?'<styleSheet xmlns="'+ns+'"><fonts count="2"><font><sz val="9"/><name val="Tahoma"/></font><font><b/><sz val="9"/><name val="Tahoma"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="2"><border/><border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7"><xf fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf><xf fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf><xf numFmtId="4" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
      :data.template==='rahati'?'<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Tahoma"/></font><font><b/><color rgb="FF08294B"/><sz val="10"/><name val="Tahoma"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFC9E3ED"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDFEEF2"/></patternFill></fill></fills><borders count="2"><border/><border><left style="thin"><color rgb="FF91AEBB"/></left><right style="thin"><color rgb="FF91AEBB"/></right><top style="thin"><color rgb="FF91AEBB"/></top><bottom style="thin"><color rgb="FF91AEBB"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf><xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf><xf fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
      :'<styleSheet xmlns="'+ns+'"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF173A63"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment wrapText="1"/></xf><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
  };
  const drawings=[];
  const pictureRows=new Set(data.pictures.map(item=>item.row));
  for(const {row,column,source,cx=990600,cy=666750} of data.pictures){
    const [uri,encoded]=source.split(',');
    const extension=uri.includes('jpeg')?'jpeg':uri.includes('png')?'png':'webp';
    if(extension==='webp')continue;
    const id=drawings.length+1, filename='photo'+id+'.'+extension;
    parts['xl/media/'+filename]=Uint8Array.from(atob(encoded),char=>char.charCodeAt(0));
    drawings.push({id,row,column,cx,cy,filename,description:data.pictures.find(item=>item.row===row&&item.column===column)?.description||'Quotation photo'});
  }
  function pictureAnchor({id,row,column,cx,cy,description}){
    const pad=28575;
    const marker=(tag,col,x,y)=>'<xdr:'+tag+'><xdr:col>'+col+'</xdr:col><xdr:colOff>'+x+'</xdr:colOff><xdr:row>'+row+'</xdr:row><xdr:rowOff>'+y+'</xdr:rowOff></xdr:'+tag+'>';
    const extent='cx="'+cx+'" cy="'+cy+'"';
    let anchor='<xdr:oneCellAnchor>'+marker('from',column,pad,pad)+'<xdr:ext '+extent+'/>';
    const rfq=data.template==='rfq';
    if(rfq){
      let endColumn=column,endOffset=pad+cx;
      while(endColumn<data.width.length-1){
        const columnWidth=Math.round(data.width[endColumn]*7)*9525;
        if(endOffset<columnWidth)break;
        endOffset-=columnWidth;
        endColumn++;
      }
      anchor='<xdr:twoCellAnchor editAs="oneCell">'+marker('from',column,pad,pad)+marker('to',endColumn,endOffset,pad+cy);
    }
    return anchor+'<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="'+id+'" name="Picture '+id+'" descr="'+xml(description)+'"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>'+
      '<xdr:blipFill><a:blip r:embed="rId'+id+'"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>'+
      '<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext '+extent+'/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>'+
      '<xdr:clientData fPrintsWithSheet="1"/></xdr:'+(rfq?'twoCellAnchor':'oneCellAnchor')+'>';
  }
  if(drawings.length){
    parts['xl/worksheets/_rels/sheet1.xml.rels']=relationships([[1,'drawing','../drawings/drawing1.xml']]);
    parts['xl/drawings/_rels/drawing1.xml.rels']=relationships(drawings.map(d=>[d.id,'image','../media/'+d.filename]));
    parts['xl/drawings/drawing1.xml']='<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'+drawings.map(pictureAnchor).join('')+'</xdr:wsDr>';
  }
  parts['[Content_Types].xml']='<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'+
    (drawings.length?'<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>':'')+'</Types>';
  const width=data.width||[42,58,25,17,17,17,22,25,25];
  const sheetRows=data.lines.map((line,i)=>{
    const row=i+1, bright=i===0||data.classNames.has(row);
    const height=data.rowHeights?.[row]??(pictureRows.has(i)?58:Math.min(180,Math.max(18,...line.map((v,j)=>15*Math.ceil(String(v).length/(width[j]||17))))));
    return '<row r="'+row+'" ht="'+height+'" customHeight="1">'+line.map((value,j)=>{
      const ref=String.fromCharCode(65+j)+row;
      const style=(['dpw','rfq','rahati-reference','financial','inspection-client'].includes(data.template))?(data.styleCells?.[ref]??(typeof value==='number'?2:0)):(bright?(typeof value==='number'?3:1):(typeof value==='number'?2:0));
      if(typeof value==='number')return '<c r="'+ref+'" s="'+style+'"><v>'+value+'</v></c>';
      return '<c r="'+ref+'" s="'+style+'" t="inlineStr"><is><t xml:space="preserve">'+xml(value)+'</t></is></c>';
    }).join('')+'</row>';
  }).join('');
  parts['xl/worksheets/sheet1.xml']='<worksheet xmlns="'+ns+'" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'+(['rfq','rahati-reference','financial','inspection-client'].includes(data.template)?'<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>':'')+'<dimension ref="A1:'+String.fromCharCode(64+width.length)+data.lines.length+'"/><cols>'+
    width.map((n,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+n+'" customWidth="1"/>').join('')+
    '</cols><sheetData>'+sheetRows+'</sheetData>'+
    (data.merged?.length?'<mergeCells count="'+data.merged.length+'">'+data.merged.map(ref=>'<mergeCell ref="'+ref+'"/>').join('')+'</mergeCells>':'')+
    '<pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/>'+
    (['financial','inspection-client'].includes(data.template)?'<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>':['dpw','rfq','rahati-reference'].includes(data.template)?'<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>':'')+
    (data.breaks?.length?'<rowBreaks count="'+data.breaks.length+'" manualBreakCount="'+data.breaks.length+'">'+data.breaks.map(id=>'<brk id="'+id+'" max="16383" man="1"/>').join('')+'</rowBreaks>':'')+
    (drawings.length?'<drawing r:id="rId1"/>':'')+'</worksheet>';
  return quotationZip(parts);
}

function downloadExcelFile(data,filename) {
  const url=URL.createObjectURL(buildQuotationWorkbook(data));
  const link=document.createElement('a');
  link.href=url;
  link.download=filename.replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-')+'.xlsx';
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}


const rahatiFieldSpecs=[
  ['reference','Quotation reference',true],['date','Quotation date',true,'date'],
  ['validityDays','Offer validity (days)',true,'number'],['deliveryDays','Delivery period from PO and permit (days)',true,'number'],
  ['completionDays','Work completion period (days)',true,'number'],['recipient','To',true],
  ['address','Address'],['phone','Telephone'],['subject','Quotation For',true],
  ['requester','Requester Name'],['location','Location'],['task','Task ID'],
  ['response','Service Provider Response',false,'textarea'],['instructions','Site instructions',false,'textarea'],
  ['notes','General Notes & Special Conditions',false,'textarea'],['payment','Terms of Payment'],
  ['remarks','Remarks',false,'textarea']
];
function rahatiQuotationFields(c,reference,template) {
  return {
    date:quotationFields(c,false).date,validityDays:'',deliveryDays:'',completionDays:'',
    recipient:'Al Bonian FM',address:'Latifa Bint Hamdan Street - Al Quoz 3',phone:'+971 55 931 1824',
    subject:[c.tenantName,c.building||c.site].filter(Boolean).join(' - '),requester:c.contact||'',location:c.site||'',
    task:c.inspection||c.id,response:'Quoted BOQ items are listed below',instructions:c.rfq?.instructions||'',
    notes:'As agreed for this quotation.',payment:'25% Advance, 75% on Completion',remarks:'',
    ...c.rahatiQuotationDetails?.[template],reference
  };
}
async function downloadQuotationExcel(dialog,filename,c,tenant) {
  const control=dialog.querySelector('.excel');if(control)control.disabled=true;
  try{
    const sheet=dialog.querySelector('.rahati-sheet,.quote-sheet');
    const data=c?dpwQuotationWorkbookData(c,tenant):sheet?.classList.contains('rahati-sheet')?await rahatiWorkbookData(sheet):await quoteWorkbookData(sheet);
    downloadExcelFile(data,filename);
  }catch(error){alert('Excel download failed: '+error.message);}
  finally{if(control)control.disabled=false;}
}
function quotationSummaryData(c,reviewedBid) {
  const awarded=c.bids[c.awardedBid];
  const bid=reviewedBid||awarded||c.bids.at(-1);
  if(!bid||!Number.isFinite(bid.total))return null;
  // For Rahati, use the same submitted Non-BOQ client rates and approved BOQ rates as the client quotation and financial summary.
  const uplift=bid.supplier==='Rahati Bayti'?budgetUplift(c,bid):null;
  if(bid.supplier==='Rahati Bayti'?!uplift:!c.snags.every(line=>Number.isFinite(line.rate)))return null;
  const selling=uplift?uplift.selling/100:total(c);
  return {lines:[
    ['Quotation summary'],
    ['Quotation reference','Case ID','Client','Property / location','Supplier','Supplier quotation reference','Supplier selection','Total supplier cost (AED, excl. VAT)','Total ABFM selling price (AED, excl. VAT)'],
    [quotationFields(c,false).reference,c.id,c.client,c.site,bid.supplier,bid.reference,bid===awarded?'Awarded':reviewedBid?'Selected quotation':'Latest quotation received',bid.total,selling]
  ],classNames:new Set([2]),pictures:[]};
}

function rahatiQuoteTotals(c,rates) {
  const subtotalCents=c.snags.reduce((sum,line,i)=>sum+cents(amount(rates[i],line.qty)),0);
  const vatCents=Math.round(subtotalCents*.05);
  return {subtotalCents,vatCents,totalCents:subtotalCents+vatCents};
}
function rahatiExcelSummary(c,reference,rates,template) {
  const fields=rahatiQuotationFields(c,reference,template);
  const {subtotalCents,vatCents,totalCents}=rahatiQuoteTotals(c,rates);
  return {lines:[
    ['Rahati Bayti quotation summary'],
    ['Rahati quotation reference','ABFM case ID','Tenant name','To','Site / address','Date','Subtotal excluding VAT (AED)','VAT (AED)','Total including VAT (AED)'],
    [fields.reference,c.id,c.tenantName||'',fields.recipient,fields.address,fields.date,subtotalCents/100,vatCents/100,totalCents/100]
  ],classNames:new Set([2]),pictures:[]};
}
function rahatiQuotationDocument(c,reference,rates,template,customerRates=[],clientView=false,actualView=false) {
  // Formal actual quotation uses vendor rates for BOQ and actual costs for non-BOQ.
  if(!clientView)rates=rahatiActualDocumentRates(c.snags,rates,customerRates);
  const details=rahatiQuotationFields(c,reference,template);
  const date=details.date?String(details.date).split('-').reverse().join('/'):'';
  const logo=globalThis.brand?.rahati||'rahati.png';
  const abfmLogo=globalThis.brand?.abfm||'abfm.jpg';
  if(rates.length!==c.snags.length||!rates.every(Number.isFinite))return '<section class="rahati-sheet"><p class="error">Quotation cannot be generated: an approved ABFM BOQ price or quotation rate is missing. Review the BOQ references before exporting.</p></section>';
  const {subtotalCents,vatCents,totalCents}=rahatiQuoteTotals(c,rates);
  const meta=(label,value,arabic)=>'<div><strong>'+label+'</strong><span>'+e(value||'–')+'</span><b lang="ar" dir="rtl">'+arabic+'</b></div>';
  const validity=e(details.validityDays||'________');
  const delivery=e(details.deliveryDays||'________');
  const completion=e(details.completionDays||'________');
  const deadline=e(c.rfq?.deadline||'as stated in the RFQ');
  const lineHeadings=clientView||actualView
    ?['SN','ITEM DESCRIPTION','Photos','UNIT','Qntty','Unit Rate','Amount']
     :['BOQ S.N.','ITEM DESCRIPTION','Photos','Qntty','UNIT','Actual Cost / Unit','Actual Cost','Client Unit Rate','Client Amount'];
  const items=c.snags.map((line,i)=>{
    const description=e(line.description);
    const rate=money(rates[i]),lineTotal=money(amount(rates[i],line.qty));
    const customerRate=Number.isFinite(customerRates[i])?money(customerRates[i]):'–';
    const customerTotal=Number.isFinite(customerRates[i])?money(amount(customerRates[i],line.qty)):'–';
    if(clientView||actualView)return [String(i+1),description+'<br><strong>'+e(line.ref||'—')+'</strong>',line.before?'<img class="rahati-quote-photo" src="'+e(line.before)+'" alt="Inspection photo">':'',e(line.unit),e(line.qty),rate,lineTotal];
    return [boqSerial(line,i),description,photo(line.before,'Before'),e(line.qty),e(line.unit),rate,lineTotal,customerRate,customerTotal];
  });
  const generalInfo=rows(['Requester Name','Quotation Request Date','Project Details','Warranty Obligation'],
    [[e(details.requester||'–'),e(date),e(c.building||c.site||'–'),'N/A']])
    +rows(['Tenant Name & Location','Site visit mandatory (Yes/No)','Material / Service / Manpower','Task ID'],
    [[e([c.tenantName,c.building||c.site].filter(Boolean).join(' - ')||'–'),'YES','Material ✓  Service ✓  Manpower ✓',e(details.task||'–')]]);
  const scopeSummary=e(c.request||c.reinstatement||c.subject||c.site||'Rectification works as per RFQ');
  const technicalRows=[
    [1,'Scope of work as per RFQ (Comply/Not Comply)',e(details.scopeResponse||'Comply')],
    [2,'Delivery Period (No. Of days) ABFM deadline for this work is '+deadline,'<span class="rahati-response-highlight">Comply: Delivery Period needed is '+delivery+' days FROM RECEIPT OF P.O. &amp; Permit</span>'],
    [3,'Cleaning of Office and warehouse as per RFQ (Comply/Not Comply)',e(details.cleaningResponse||'Comply')],
    [4,'Any Snag Raised by Al Bonian &amp; Client to be completed on time (Comply/Not Comply)',e(details.rectificationResponse||'Comply')],
    [5,'Upon completion of the work, the contractor shall submit the before photographs (as attached in the RFQ) along with the corresponding after photographs in the prescribed Excel sheet format. The completed photo report must be submitted on the same day as the project completion deadline (Comply/Not Comply)','<span class="rahati-response-highlight">NOT Comply: Completion photos will be submitted AFTER Completion Not on the same date, and will need a few days for submission.</span>'],
    [6,'Water and power supply required for the execution of the work shall be arranged by the service provider at the site. (Comply/Not Comply)',e(details.utilitiesResponse||'Comply')]
  ];
  const technical=rows(['SN','DESCRIPTION','Service Provider Response'],technicalRows)
    .replace('<div class="wide">','<div class="wide rahati-technical-table">')
    .replace('<table>','<table class="rahati-technical-grid">');
  const itemTable=rows(lineHeadings,items).replace('<div class="wide">','<div class="wide rahati-items">');
  const notes=[
    '1- Full access to Premises, Permits, Permissions must be Provided By Client.',
    '2- Power and utilities to be provided by Client.',
    '3- Suitable and sufficient work space to be provided by client.',
    '4- Gate Pass Shall be Arranged by CLIENT NOT CONTRACTOR.',
    '5- No Authorities documentation, approvals & or fees and/or Submittals are included.',
    '6- Upon inspection by Al Bonian & client, if any snag is raised, the contractor must rectify it within agreed working days.',
    '7- Water and Power to be arranged by Client On site.',
    '8- Execution & Delivery of Any Listed Item above is Subject to Suppliers & Local Market Availability.'
  ].join('\n');
  return '<section class="rahati-sheet rahati-detailed '+(clientView?'rahati-client-price':actualView?'rahati-actual-cost':'rahati-comparison')+'">'+
    '<div class="rahati-reference-header"><div class="rahati-letterhead"><div class="rahati-logo-block"><img src="'+e(logo)+'" alt="Rahati Bayti Technical Services"><span>www.bayti-rahati.com</span><span>br-d@bayti-rahati.com</span></div><strong class="rahati-trn">TRN: 104661333500003</strong><div class="rahati-company-details"><strong>Rahati Bayti - LLC</strong><span lang="ar" dir="rtl">راحتـــي بيتــــي ش.ذ.م.م</span><span>+971 52 521 9905</span><span>+971 50 911 5350</span></div></div>'+
    '<div class="rahati-reference-meta"><div class="rahati-reference-title"><strong>QUOTATION</strong><b lang="ar" dir="rtl">عــــرض أسعـــار</b></div><div class="rahati-reference-number"><strong>No. '+e(details.reference)+'</strong><strong>Date: '+e(date)+'</strong></div>'+
    meta('To.:',details.recipient,'حضرة:')+meta('Address:',details.address,'العنوان:')+meta('Tel.:',details.phone,'هاتف:')+meta('Quotation For:',details.subject,'عرض لزوم:')+'</div>'+
    '<div class="rahati-rfq"><img src="'+e(abfmLogo)+'" alt="Al Bonian FM"><div><strong>Request For Quotation (RFQ)</strong><br>Procurement and Logistics Department</div></div></div>'+
    '<h3 class="rahati-general-heading">General Information</h3>'+generalInfo+
    '<p class="rahati-scope-summary"><strong>Project Scope Summary:</strong> '+scopeSummary+'</p>'+
    '<h3 class="rahati-tech-heading">Technical Qualification Sheet</h3>'+technical+
    itemTable+
    '<div class="rahati-offer-terms"><p>This Offer is Valid for <strong>'+validity+'</strong> Days Only</p>'+
    '<p>Delivery period: <strong>'+delivery+'</strong> Days FROM RECEIPT OF P.O. &amp; Permit</p>'+
    '<p>Completion: <strong>'+completion+'</strong> Days from Permit and Advance Payment</p>'+
    '<p class="rahati-advance-note">NO WORKS SHALL COMMENCE PRIOR TO RECEIPT OF ADVANCE PAYMENT</p></div>'+
    '<table class="rahati-totals"><tbody>'+
    [['Total Excluding VAT',subtotalCents],['5% VAT',vatCents],['Total Including VAT',totalCents]].map(([label,value])=>'<tr><th scope="row">'+label+'</th><td>'+money(value/100)+'</td></tr>').join('')+
    '</tbody></table>'+
    '<h3 class="rahati-vendor-heading">Preferred Vendor Details (preferred by client/technically recommended by Operations)</h3>'+
    '<div class="rahati-vendor-details"><strong>Vendor Name:</strong> Rahati Bayti Technical Services LLC <strong>Contact Number:</strong> 050 911 5350</div>'+
    '<h3 class="rahati-notes-heading">Important General Notes, Terms &amp; Special Conditions:</h3>'+
    '<div class="rahati-general-notes">'+e(notes)+(details.notes&&details.notes!=='As agreed for this quotation.'?'<p><strong>Additional notes:</strong> '+e(details.notes)+'</p>':'')+'</div>'+
    '<div class="rahati-payment-grid"><section><strong>Terms Of Payment:</strong><p>'+e(details.payment||'25% Advance, 75% on Completion')+'</p></section>'+
    '<section><strong>Payment Transfer Details:</strong><p><strong>Bank Name:</strong> Al Mashreq Bank<br><strong>Beneficiary:</strong> RAHATI BAYTI TECHNICAL SERVICES L.L.C<br><strong>Acc. Number:</strong> 019 101 334 068<br><strong>IBAN:</strong> AE 26033 0000 0191 0133 4068<br><strong>Swift Code:</strong> BOMLAEAD</p></section>'+
    '<section><strong>Authorized Stamp</strong></section></div>'+
    '<div class="rahati-remarks"><strong>Remarks:</strong><div>'+e(details.remarks||'')+'</div></div>'+
    '<div class="quote-signatures"><div><strong>Al Bonian FM</strong><span class="quote-sign-line"></span><span>Authorized Signatory · Date: __________</span></div>'+
    '<div><strong>Authorized Signatory</strong><span class="quote-sign-line"></span><span>Signature · Date: __________</span></div></div></section>';
}
function rahatiQuotationFilename(c,reference,view,template){
  const safe=value=>String(value||'').normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().replace(/[. ]+$/,'');
  return ['RB-QR',safe(c.client)||'Client',safe(reference)||'Quotation',view,safe(template)].filter(Boolean).join('-');
}
function printRahatiQuotation(c,reference,view,template){
  printWithDocumentTitle(rahatiQuotationFilename(c,reference,view,template));
}
function printWithDocumentTitle(name){
  const previous=document.title;
  let timer;
  const restore=()=>{document.title=previous;clearTimeout(timer);window.removeEventListener('afterprint',restore);};
  document.title=name;
  window.addEventListener('afterprint',restore,{once:true});
  timer=setTimeout(restore,120000);
  printFullPhotos();
}
function showRecordedRahatiQuotation(c,bid,view='actual') {
  if(!bid||bid.supplier!=='Rahati Bayti')return;
  const template=bid.template==='standard'?'standard':'detailed';
  const quoteCase={...c,rahatiQuotationDetails:{...c.rahatiQuotationDetails,...(bid.details||{})}};
  const rates=Array.isArray(bid.rates)?bid.rates:[];
  const customerRates=Array.isArray(bid.customerRates)?bid.customerRates:[];
  if(!quotationScopeAligned(c.snags,bid)){$('error').textContent='This submitted quotation no longer matches the current scope. Refer to its original attachment for the historical price.';return;}
  const finalCustomerRates=rahatiClientRates(c.snags,rates,customerRates);
  const dialog=document.createElement('dialog');
  dialog.className='rahati-quotation-dialog';
  const render=()=>{
    const client=view==='client';
    dialog.innerHTML=(client
      ?rahatiQuotationDocument(quoteCase,bid.reference,finalCustomerRates,template,[],true)
      :rahatiQuotationDocument(quoteCase,bid.reference,rates,template,finalCustomerRates,false,true))+
      '<p><strong>'+(client?'Client-price quotation':'Actual-cost quotation')+'</strong></p>'+
      '<button class="actual secondary" type="button">Actual-cost quotation</button> <button class="client secondary" type="button">Client-price quotation</button> '+
      '<button class="print" type="button">Print / Save PDF</button> <button class="excel secondary" type="button">Download Excel</button> '+
      '<button class="summary secondary" type="button">Download Excel summary</button> '+
      (bid.manualAttachment?.data?'<button class="manual secondary" type="button">Download manual quotation</button> ':'')+
      '<button class="dismiss secondary" type="button">Close</button>';
    dialog.querySelector('.actual').onclick=()=>{view='actual';render();};
    dialog.querySelector('.client').onclick=()=>{view='client';render();};
    dialog.querySelector('.print').onclick=()=>printRahatiQuotation(quoteCase,bid.reference,client?'Client':'Actual',template);
    dialog.querySelector('.excel').onclick=()=>downloadQuotationExcel(dialog,rahatiQuotationFilename(quoteCase,bid.reference,client?'Client':'Actual',template));
    dialog.querySelector('.summary').onclick=()=>downloadExcelFile(rahatiExcelSummary(quoteCase,bid.reference,client?finalCustomerRates:rates,template),bid.reference+'-Rahati-'+(client?'Client':'Actual')+'-Summary');
    const manual=dialog.querySelector('.manual');
    if(manual)manual.onclick=()=>downloadRahatiManualAttachment(bid.manualAttachment);
    dialog.querySelector('.dismiss').onclick=()=>dialog.close();
  };
  render();
  document.body.append(dialog);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
}
function downloadRahatiManualAttachment(file){
  if(!file?.data?.startsWith('data:')&&!isCaseMedia(file?.data))return;
  const link=document.createElement('a');
  link.href=file.data;link.download=String(file.name||'Rahati-quotation').replace(/[\\/]/g,'');
  document.body.append(link);link.click();link.remove();
}
function showRahatiQuotation(c,bidForm) {
  const formData=new FormData(bidForm);
  if (formData.get('supplier')!=='Rahati Bayti' || !bidForm.reportValidity())return;
  let reference=String(formData.get('reference')||'').trim();
  const template=formData.get('rahatiTemplate')==='standard'?'standard':'detailed';
  const rates=c.snags.map((_,i)=>readRate(formData.get('rate'+i)));
  const customerRates=rahatiClientRates(c.snags,rates,c.snags.map((snag,i)=>isNonBoq(snag)?readRate(formData.get('customerRate'+i)):null));
  if(!reference || rates.some(rate=>rate===null)||customerRates.some(rate=>rate===null)){
    $('error').textContent='Enter a quotation reference, actual cost and client price for every line.';
    return;
  }
  const dialog=document.createElement('dialog');
  dialog.className='rahati-quotation-dialog';
  dialog.setAttribute('aria-labelledby','rahati-quote-title');
  const renderSheet=()=>rahatiQuotationDocument(c,reference,rates,template,customerRates);
  const specs=rahatiFieldSpecs.filter(([key])=>template==='detailed'||!['requester','location','task','response','instructions'].includes(key));
  dialog.innerHTML=renderSheet()+quotationEditor(specs,rahatiQuotationFields(c,reference,template))+
    '<button class="edit-quotation secondary" type="button">Edit quotation details</button> <span class="quote-save-status" role="status"></span> '+
    '<button class="print" type="button">Print / Save PDF</button> <button class="excel secondary" type="button">Download Excel</button> <button class="vendor-summary secondary" type="button">Download Excel summary</button> <button class="dismiss secondary" type="button">Close</button>';
  document.body.append(dialog);
  dialog.querySelector('.print').onclick=()=>printRahatiQuotation(c,reference,'Actual-Client',template);
  dialog.querySelector('.excel').onclick=()=>downloadQuotationExcel(dialog,rahatiQuotationFilename(c,reference,'Actual-Client',template));
  dialog.querySelector('.vendor-summary').onclick=()=>downloadExcelFile(rahatiExcelSummary(c,reference,rahatiActualDocumentRates(c.snags,rates,customerRates),template),reference+'-Rahati-Summary');
  wireQuotationEditor(dialog,renderSheet,async updates=>{
    const previous=c.rahatiQuotationDetails;
    c.rahatiQuotationDetails={...previous,[template]:updates};
    try{await save('/api/state',{cases,catalog},false);}
    catch(error){c.rahatiQuotationDetails=previous;throw Error('Unable to save quotation details: '+error.message);}
    reference=updates.reference;
    bidForm.elements.reference.value=reference;
    return 'Quotation details saved.';
  });
  dialog.querySelector('.dismiss').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
}
async function importRahatiBid(c,file) {
  if (!file?.size || file.size>5000000) throw Error('Select the quotation PDF returned by Rahati Bayti.');
  const document=await file.text();
  let quote;
  try {
    if(document.startsWith('%PDF-')){
      const payload=document.match(/^%ABFM-RAHATI-QUOTE ([^\r\n]+)$/m)?.[1];
      if(!payload || payload.length>500000)throw Error();
      quote=JSON.parse(decodeURIComponent(payload));
    } else {
      quote=JSON.parse(document);
    }
  } catch {
    throw Error('Import an original quotation from the previous Rahati rate card. For new quotations, preview and record the rates directly in this case.');
  }
  if(quote?.caseId!==c.id||!Array.isArray(quote.lines)||quote.lines.length!==c.snags.length)throw Error('This quotation does not match the case.');
  const rates=quote.lines.map((line,i)=>{
    if(line?.key!==lineKey(c.snags[i],i))throw Error('The quotation lines do not match the issued rate card.');
    return readRate(line.rate);
  });
  recordBid(c,'Rahati Bayti',quote.reference,rates,quote.lines.map(line=>readRate(line.customerRate)));
}


const inspectionHeaderFields=[
  ['building','Building Name',true],['location','Location',true],['date','Survey Date',true,'date'],
  ['task','Task ID'],['engineer','Inspector Name',true],['lessee','Lessee Name'],['ackDate','Acknowledgement Date',false,'date'],
  ['remarks','Inspection Remarks',false,'textarea']
];
const inspectionItems=c=>c.snags.length?c.snags:[{location:c.site,notes:'No reinstatement work is required.'}];
const hasRahatiClientPreview=c=>{
  const bid=currentRahatiBid(c);
  return Boolean(budgetUplift(c,bid));
};
function inspectionFields(c) {
  const fields={building:c.building||c.site,location:c.site,tenant:c.tenantName||'',date:c.date||'',task:c.inspection||c.id,engineer:c.engineer||'',lessee:'',ackDate:'',remarks:''};
  inspectionItems(c).forEach((snag,i)=>{
    fields['location'+i]=snag.location||'';
    fields['notes'+i]=snag.notes||'';
  });
  return {...fields,...c.inspectionDetails};
}
function inspectionEditor(c) {
  const items=inspectionItems(c).flatMap((_,i)=>[
    ['location'+i,'Item '+(i+1)+' location',true],
    ['notes'+i,'Item '+(i+1)+' comment / concern',false,'textarea'],
  ]);
  return quotationEditor([...inspectionHeaderFields,...items],inspectionFields(c),'Edit inspection report');
}
function attachInspectionEditor(dialog,c) {
  wireQuotationEditor(dialog,()=>'<div class="inspection-document">'+inspectionReport(c)+'</div>',async updates=>{
    const old=inspectionFields(c);
    if(!Object.keys(updates).some(key=>updates[key]!==String(old[key]??'')))return '';
    const previous=c.inspectionDetails;
    const history=c.history.slice();
    c.inspectionDetails=updates;
    log(c,'Inspection report details updated');
    try{await save();}
    catch(error){c.inspectionDetails=previous;c.history=history;throw Error('Unable to save inspection details: '+error.message);}
    return 'Inspection report saved.';
  },'.inspection-document');
}
function openAssignedSnagEditor(c,snag,index){
  if(c.step!==1)return;
  const dialog=document.createElement('dialog');
  dialog.className='snag-edit-dialog';
  dialog.innerHTML='<form id="assignedSnagEditForm"><h2>Edit snag item · '+e(snag.ref||index+1)+'</h2>'+
    '<label>Scope of work<textarea name="description" required maxlength="5000">'+e(snag.description||'')+'</textarea></label>'+
    '<div class="snag-edit-inline-fields"><label>Qty<input name="qty" type="number" required min=".01" max="100000000" step=".01" value="'+e(snag.qty??'')+'"></label>'+
    '<label>Unit<input name="unit" type="text" required maxlength="100" value="'+e(snag.unit||'')+'"></label></div>'+
    '<label>Observation / recommended work<textarea name="notes" maxlength="5000">'+e(snag.notes||'')+'</textarea></label>'+
    '<div class="snag-existing-photos">'+[['Before',snag.before],['After',snag.after]].filter(([,src])=>isPhotoSource(src)).map(([label,src])=>'<div><strong>'+label+' photo</strong><img loading="lazy" src="'+e(isCaseMedia(src)?src+'/preview':src)+'" alt="'+label+' snag photo"><a class="snag-photo-download" href="'+e(src)+'" download="'+e(c.id+'-'+(index+1)+'-'+label.toLowerCase()+(isCaseMedia(src)?'':'.'+(src.startsWith('data:image/png')?'png':src.startsWith('data:image/webp')?'webp':'jpg')))+'">Download '+label.toLowerCase()+' photo</a></div>').join('')+'</div>'+
    '<p class="error" role="alert"></p><button type="submit">Save changes</button> <button class="secondary cancel-snag-edit" type="button">Cancel</button></form>';
  const formElement=dialog.querySelector('form');
  const error=dialog.querySelector('[role="alert"]');
  dialog.querySelector('.cancel-snag-edit').onclick=()=>dialog.close();
  formElement.onsubmit=async event=>{
    event.preventDefault();
    if(!formElement.reportValidity())return;
    const fields=Object.fromEntries(new FormData(formElement));
    const qty=Number(fields.qty);
    if(!Number.isFinite(qty)||qty<=0){error.textContent='Enter a quantity greater than zero.';return;}
    const previous={description:snag.description,qty:snag.qty,unit:snag.unit,notes:snag.notes};
    Object.assign(snag,{description:String(fields.description||'').trim(),qty,unit:String(fields.unit||'').trim(),notes:String(fields.notes||'').trim()});
    log(c,'Edited snag item '+snag.ref+' during Inspection Assigned');
    const submit=formElement.querySelector('button[type="submit"]');submit.disabled=true;
    try{await save('/api/state',{cases,catalog});dialog.close();}
    catch(saveError){Object.assign(snag,previous);error.textContent=saveError.message;submit.disabled=false;}
  };
  document.body.append(dialog);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
}
function confirmedSnagEditor(c){
  if(c.step!==2)return '';
  if(!c.snags.length)return '<section class="confirmed-snag-editor"><p>No snag points remain. Record that no reinstatement is required to close this case.</p>'+button('no-work','Confirm no reinstatement required')+'</section>';
  return '<section class="confirmed-snag-editor"><h3>Review confirmed snag points</h3><p class="meta">Open Edit in a snag row to apply client feedback before sending the RFQ. BOQ references and approved rates stay linked to the selected item.</p></section>';
}
function confirmedSnagRowEditor(snag,index){
  return '<details class="confirmed-snag-row-editor"><summary>Edit</summary><form id="confirmedSnag'+index+'" class="confirmed-snag-item">'+
    field('description','Scope / work description','text','value="'+e(snag.description||'')+'"')+
    field('qty','Qty','number','min=".01" step=".01" value="'+e(snag.qty)+'"')+
    field('unit','Unit','text','value="'+e(snag.unit||'')+'"')+
    '<label>Observation / recommended work<textarea name="notes">'+e(snag.notes||'')+'</textarea></label>'+
    (snag.before?'<p class="meta">A before photo is saved. Select a file only to replace it.</p>':'')+
    upload('before','Replace before photo')+
    '<div class="snag-edit-actions"><button type="submit">Save snag changes</button><button type="button" class="secondary" id="deleteConfirmedSnag'+index+'">Delete snag point</button></div></form></details>';
}
function inspectionReportNumber(c,snag,details=inspectionFields(c)) {
  const tenant=String(details.tenant||c.tenantName||'').trim();
  const building=String(details.building||c.building||c.site||'').trim();
  return [snag?'SN':'IN',tenant,building].filter(Boolean).join('-');
}
function inspectionReportFilename(number) {
  return number.replace(/[<>:"/\\|?*\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().replace(/[. ]+$/,'');
}
function clientInspectionModel(c){
  const d=inspectionFields(c);
  const date=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'')?v.split('-').reverse().join('/'):String(v||'');
  const building=[d.tenant||c.tenantName,d.building||c.building,c.site].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join(' - ');
  return {building,location:d.location||'',date:date(d.date),engineer:d.engineer||'',lessee:d.lessee||'',ackDate:date(d.ackDate||d.date),remarks:d.remarks||'',items:inspectionItems(c).map((s,i)=>({number:i+1,before:s.before||'',description:[d['location'+i],s.ref,s.description,d['notes'+i]||s.notes].filter(Boolean).join('\n'),qtyUnit:s.qty!=null?[s.qty,s.unit].filter(v=>v!=null&&v!=='').join(' '):''}))};
}
function clientInspectionHtml(c){
  const m=clientInspectionModel(c),logo=globalThis.brand?.abfm||'abfm.jpg',pages=[];
  const ack='<table class="client-inspection-ack"><colgroup><col style="width:24%"><col></colgroup><tbody><tr><th colspan="2">LESSEE ACKNOWLEDGEMENT &amp; SIGNATURES</th></tr><tr><td colspan="2">I, '+e(m.lessee||'......................................')+', acknowledge the receipt and inspection of the facility as per the conditions outlined in this document.</td></tr><tr><td>Lessee Name &amp; Signature:</td><td></td></tr><tr><td>Date</td><td>'+e(m.ackDate)+'</td></tr><tr><td>Inspector Name and Signature</td><td>'+e(m.engineer)+'</td></tr>'+(m.remarks?'<tr><td>Remarks</td><td>'+e(m.remarks)+'</td></tr>':'')+'</tbody></table>';
  for(let offset=0;offset<m.items.length;offset+=4){
    const rows=m.items.slice(offset,offset+4).map(s=>'<tr><td>'+s.number+'</td><td>'+(s.before?'<img class="inspection-photo" src="'+e(s.before)+'" alt="Inspection photo '+s.number+'">':'')+'</td><td class="client-inspection-description">'+e(s.description)+'</td><td class="inspection-priority"></td><td class="client-inspection-qty">'+e(s.qtyUnit)+'</td></tr>').join('');
    pages.push('<section class="inspection-sheet client-inspection-reference"><table class="client-inspection-letterhead"><colgroup><col style="width:15%"><col style="width:32%"><col style="width:15%"><col style="width:38%"></colgroup><tbody><tr><td class="client-inspection-logo"><img src="'+e(logo)+'" alt="Al Bonian FM"></td><th colspan="3" id="inspection-title-'+pages.length+'">EOL FACILITY INSPECTION REPORT</th></tr><tr><th>Building Name</th><td>'+e(m.building)+'</td><th>Location</th><td>'+e(m.location)+'</td></tr><tr><th>Survey Date</th><td>'+e(m.date)+'</td><th>Inspector</th><td>'+e(m.engineer)+'</td></tr></tbody></table><table class="client-inspection-grid"><colgroup><col style="width:7%"><col style="width:35%"><col style="width:39%"><col style="width:9%"><col style="width:10%"></colgroup><thead><tr><th>SL.NO</th><th>Area / Photo Graph</th><th>Location / Comment / BOQ/Work Description</th><th>Priority</th><th>Qty/Unit</th></tr></thead><tbody>'+rows+'</tbody></table>'+(offset+4>=m.items.length?ack:'')+'</section>');
  }
  return pages.join('');
}
async function clientInspectionWorkbookData(c){
 const m=clientInspectionModel(c),data={template:'inspection-client',sheetName:'Inspection Report',lines:[],pictures:[],width:[12,42,40,13,15],classNames:new Set(),merged:[],styleCells:{},rowHeights:{},breaks:[]};
 const row=(values,style,height)=>{const n=data.lines.push(Array.from({length:5},(_,i)=>values[i]??''));data.rowHeights[n]=height;for(let i=0;i<5;i++)data.styleCells[String.fromCharCode(65+i)+n]=style;return n;};
 const merge=(n,a,b)=>data.merged.push(a+n+':'+b+n);
 const full=(value,style,height)=>{const n=row([value],style,height);merge(n,'A','E');return n;};
 async function picture(source,n,col,w,h,description){
   if(!source)return;
   const img=new Image();img.src=source;await img.decode();
   const scale=Math.min(w/img.naturalWidth,h/img.naturalHeight),canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(img.naturalWidth*scale*2));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale*2));canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
   data.pictures.push({row:n-1,column:col,source:canvas.toDataURL('image/png'),cx:Math.round(canvas.width*9525/2),cy:Math.round(canvas.height*9525/2),description});
 }
 for(let offset=0;offset<m.items.length;offset+=4){
   if(offset)data.breaks.push(data.lines.length);
   const title=row(['','EOL FACILITY INSPECTION REPORT'],1,44);merge(title,'B','E');await picture(globalThis.brand?.abfm||'abfm.jpg',title,0,75,48,'Al Bonian FM');
   const meta1=row(['Building Name',m.building,'Location',m.location],2,32);merge(meta1,'D','E');
   const meta2=row(['Survey Date',m.date,'Inspector',m.engineer],2,22);merge(meta2,'D','E');
   row(['SL.NO','Area / Photo Graph','Location / Comment / BOQ/Work Description','Priority','Qty/Unit'],3,31);
   for(const item of m.items.slice(offset,offset+4)){
     const n=row([item.number,'',item.description,'',item.qtyUnit],4,Math.min(409,Math.max(75,12*item.description.split('\n').reduce((s,l)=>s+Math.max(1,Math.ceil(l.length/35)),0))));
     data.styleCells['D'+n]=5;await picture(item.before,n,1,275,94,'Inspection photo '+item.number);
   }
 }
 full('LESSEE ACKNOWLEDGEMENT & SIGNATURES',6,25);
 full('I, '+(m.lessee||'......................................')+', acknowledge the receipt and inspection of the facility as per the conditions outlined in this document.',7,32);
 for(const [label,value] of [['Lessee Name & Signature:',''],['Date',m.ackDate],['Inspector Name and Signature',m.engineer],...(m.remarks?[['Remarks',m.remarks]]:[])]){
   const n=row([label,value],7,35);merge(n,'B','E');
 }
 return data;
}
function clientInspectionExcelStyles(ns){
 const font=(size,bold=false,white=false)=>'<font>'+(bold?'<b/>':'')+(white?'<color rgb="FFFFFFFF"/>':'')+'<sz val="'+size+'"/><name val="Arial"/></font>';
 const fill=color=>'<fill><patternFill patternType="solid"><fgColor rgb="'+color+'"/><bgColor indexed="64"/></patternFill></fill>';
 const border='<border>'+['left','right','top','bottom'].map(n=>'<'+n+' style="thin"><color rgb="FF000000"/></'+n+'>').join('')+'<diagonal/></border>';
 const xf=(font,fill,align)=>'<xf xfId="0" fontId="'+font+'" fillId="'+fill+'" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="'+align+'" vertical="center" wrapText="1"/></xf>';
 return '<styleSheet xmlns="'+ns+'"><fonts count="4">'+font(10)+font(18,true)+font(10,true)+font(10,false,true)+'</fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+fill('FFFFFFFF')+fill('FFFFFFFF')+fill('FF061B54')+'</fills><borders count="2"><border/>'+border+'</borders><cellStyleXfs count="1"><xf fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8">'+[xf(0,0,'left'),xf(1,0,'center'),xf(2,2,'left'),xf(2,2,'center'),xf(0,2,'center'),xf(0,3,'center'),xf(3,4,'left'),xf(0,0,'left')].join('')+'</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}
async function inspectionWorkbookData(c,snag) {
  const details=inspectionFields(c);
  const sheetName=snag?'Snag Report':'Inspection Report';
  const lines=[
    [sheetName],
    ['Report No.',inspectionReportNumber(c,snag,details)],
    ['Case Reference',caseLabel(c)],
    ['Tenant Name',details.tenant||''],
    ['Building Name',details.building||''],
    ['Location',details.location||''],
    ['Survey Date',details.date||''],
    ['Task ID',details.task||c.inspection||c.id],
    ['Inspector',details.engineer||''],
    [],
    ['Sl.No','Photo','BOQ Reference Number','Description','Qty','Unit','Priority'],
  ];
  const classNames=new Set([lines.length]),pictures=[];
  for(const [index,item] of inspectionItems(c).entries()){
    if(isPhotoSource(item.before)){
      const source=await mediaDataUrl(item.before);
      if(/^data:image\/(?:jpeg|png);base64,/.test(source))pictures.push({row:lines.length,column:1,source,description:'Before photo '+(index+1)});
      else {const img=new Image();img.src=source;await img.decode();const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;canvas.getContext('2d').drawImage(img,0,0);pictures.push({row:lines.length,column:1,source:canvas.toDataURL('image/png'),description:'Before photo '+(index+1)});}
    }
    lines.push([index+1,'',item.ref||'',[details['location'+index],item.description,details['notes'+index]||item.notes].filter(Boolean).join('\n'),item.qty??'',item.unit||'','']);
  }
  return {sheetName,lines,pictures,classNames,width:[8,30,25,60,10,12,14]};
}
function inspectionReport(c,rfq=false,snag=false) {
  if(!rfq&&!snag)return clientInspectionHtml(c);
  const details=inspectionFields(c);
  const reportNumber=inspectionReportNumber(c,snag,details);
  const date=details.date.split('-').reverse().join('/');
  const ackDate=details.ackDate.split('-').reverse().join('/');
  const logo = globalThis.brand?.abfm || 'abfm.jpg';
  const observations=inspectionItems(c).map((snag,i)=>({...snag,location:details['location'+i],notes:details['notes'+i]}));
  const perPage=rfq?2:4;
  const pages = [];
  for (let offset = 0; offset < observations.length; offset += perPage) {
    pages.push(observations.slice(offset, offset + perPage));
  }
  const acknowledgement = '<section class="inspection-signatures"><h3>1. LESSEE ACKNOWLEDGEMENT &amp; SIGNATURES</h3>'+
    (details.remarks?'<p class="inspection-comment"><strong>Remarks:</strong> '+e(details.remarks)+'</p>':'')+
    '<p>I, '+e(details.lessee||'________________________')+', acknowledge the receipt and inspection of the facility as per the conditions outlined in this document.</p>'+
    '<p>Lessee Name &amp; Signature: '+e(details.lessee)+' ________________________________________</p>'+
    '<p>Date: '+e(ackDate||'____________________')+'</p>'+
    '<div class="inspection-signature-grid"><div><strong>Al Bonian FM</strong><p>'+e(details.engineer||'')+'</p><span>Signature: ____________________</span><span>Date: ______________</span></div>'+
    '<div><strong>Authorized Signatory</strong><span>Signature: ____________________</span><span>Date: ______________</span></div></div></section>';
  return pages.map((page,index)=>{
    const observationRows = page.map((s,i)=>'<tr><td>'+(index*perPage+i+1)+'</td><td>'+
      (s.before ? '<img class="inspection-photo" src="'+e(s.before)+'" alt="Inspection photograph for '+e(s.location)+'">' : '')+
      '</td>'+'<td class="inspection-boq-ref">'+e(s.ref||'')+'</td>'+'<td><strong>'+e(s.location)+'</strong><div class="inspection-comment">'+[s.description,s.notes].filter(Boolean).map(e).join('<br>')+'</div></td>'+
      '<td>'+e(s.qty??'')+'</td><td>'+e(s.unit||'')+'</td>'+(rfq?'':'<td class="inspection-priority"></td>')+'</tr>').join('');
    const rfqNote=rfq?'<div class="inspection-rfq-notes">'+
      (c.rfq?.deadline?'<p><strong>Quotation deadline:</strong> '+e(c.rfq.deadline)+'</p>':'')+
      (c.rfq?.instructions?'<p><strong>Site instructions:</strong> '+e(c.rfq.instructions)+'</p>':'')+
      (c.snags.some(isNonBoq)?'<p><strong>Non-BOQ custom scope:</strong> These items are outside the approved BOQ. Rahati must price each separately and provide both its actual cost and proposed customer price. Enter the actual cost net of any agreed discount.</p>':'')+
      '</div>':'';
    return '<section class="inspection-sheet"><div class="inspection-heading"><img src="'+e(logo)+'" alt="Al Bonian FM">'+
      '<h2 id="inspection-title-'+index+'">'+(rfq?'Request for Quotation (RFQ)':snag?'Snag Report':'End of Lease Inspection Report')+'</h2></div>'+
      '<div class="inspection-meta"><div><strong>Building Name:</strong> '+e(details.building)+'</div><div><strong>Case Reference:</strong> '+e(caseLabel(c))+'</div>'+(!rfq?'<div><strong>Report No.:</strong> '+e(reportNumber)+'</div>':'')+'<div><strong>Tenant Name:</strong> '+e(details.tenant||'–')+'</div><div><strong>Location:</strong> '+e(details.location)+'</div>'+
      '<div><strong>Survey Date:</strong> '+e(date)+'</div><div><strong>Task ID:</strong> '+e(details.task||c.inspection||c.id)+'</div><div><strong>Inspector:</strong> '+e(details.engineer)+'</div>'+
      '<div class="inspection-count">Composed of '+pages.length+(pages.length===1?' Page':' Pages')+'</div></div>'+
      '<table class="inspection-table '+(rfq?'rfq-table':'client-inspection-table')+'"><colgroup>'+('<col>'.repeat(rfq?6:7))+'</colgroup>'+
      '<thead><tr>'+ (rfq?['Sl.No','Photo','BOQ Reference Number','Description','Qty','Unit']:['Sl.No','Photo','BOQ Reference Number','Description','Qty','Unit','Priority']).map(label=>'<th scope="col">'+label+'</th>').join('')+'</tr></thead>'+
      '<tbody>'+observationRows+'</tbody></table>'+(index===pages.length-1?(rfq?rfqNote:'')+acknowledgement:'')+'</section>';
  }).join('');
}


const quotationFieldSpecs=[
  ['client','Client Name',true],['property','Property Name',true],['contact','Contact Person'],
  ['location','Works Location',true],['reference','Ref. No.',true],['date','Date',true,'date'],['task','Task ID'],
  ['subject','Subject',true],['requirement','Works Requirement'],['additional','Additional Information'],
  ['validity','Quotation Validity'],['delivery','Materials Delivery Period'],['completion','Works Completion Period'],
  ['warranty','Warranty (as applicable)'],['urgency','Urgency of Works'],['payment','Payment Terms'],['remarks','Remarks',false,'textarea']
];
const quotationKey=tenant=>tenant?'tenant':'client';
function quotationFields(c,tenant) {
  const dateParts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Dubai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const part=type=>dateParts.find(item=>item.type===type).value;
  const days=c.days||duration(total(c));
  return {
    client:c.client||'',property:[c.tenantName,c.building||c.site].filter(Boolean).join(' - '),contact:c.contact||'',location:c.site||'',
    reference:(c.quotationReference||c.id)+(tenant?'-Tenant':''),date:part('year')+'-'+part('month')+'-'+part('day'),
    task:c.inspection||c.reinstatement||c.id,subject:'EOL Reinstatement Works – '+c.site,
    requirement:'End of lease reinstatement',additional:'',validity:'30 Days',delivery:'',
    completion:days?days+' days from order confirmation':'To be agreed',
    warranty:'',urgency:c.priority||'',payment:'As per agreement',remarks:'',
    ...c.quotationDetails?.[quotationKey(tenant)]
  };
}
function quotationEditor(specs,fields,title='Edit quotation details') {
  return '<form class="quotation-editor" hidden><h3>'+e(title)+'</h3><p class="error" role="alert"></p>'+
    specs.map(([key,label,required,type])=>{
      const field=type==='textarea'?'<textarea name="'+key+'" maxlength="2000" rows="3">'+e(fields[key])+'</textarea>'
        : '<input name="'+key+'" type="'+(type||'text')+'"'+(required?' required':'')+' maxlength="500" value="'+e(fields[key])+'">';
      return '<label>'+label+field+'</label>';
    }).join('')+
    '<button type="submit">Save details</button><button type="button" class="cancel-edit secondary">Cancel</button></form>';
}
function wireQuotationEditor(dialog,renderSheet,saveDetails,sheetSelector='.quote-sheet,.rahati-sheet') {
  const editor=dialog.querySelector('.quotation-editor');
  const edit=dialog.querySelector('.edit-quotation');
  const notice=dialog.querySelector('.quote-save-status');
  const print=dialog.querySelector('.print'),excel=dialog.querySelector('.excel');
  const toggle=open=>{
    editor.hidden=!open;
    edit.hidden=open;
    print.disabled=open;
    if(excel)excel.disabled=open;
    const summary=dialog.querySelector('.vendor-summary');
    if(summary)summary.disabled=open;
    if(open){
      notice.textContent='';
      editor.querySelector('input,textarea')?.focus();
    }
  };
  edit.onclick=()=>toggle(true);
  editor.querySelector('.cancel-edit').onclick=()=>{editor.reset();editor.querySelector('.error').textContent='';toggle(false);};
  editor.onsubmit=async event=>{
    event.preventDefault();
    const updates=Object.fromEntries(Array.from(new FormData(editor),([key,value])=>[key,value.trim()]));
    try{
      const result=await saveDetails(updates);
      if(result){
        dialog.querySelector(sheetSelector).outerHTML=renderSheet();
        for(const [key,value] of Object.entries(updates))editor.elements[key].defaultValue=value;
      }
      toggle(false);
      notice.textContent=result||'';
    }catch(error){editor.querySelector('.error').textContent=error.message;}
  };
}
function attachQuotationEditor(dialog,c,tenant) {
  wireQuotationEditor(dialog,()=>quotationDocument(c,tenant),async updates=>{
    if(c.step>=7)throw Error('These quotation details are locked after client submission.');
    const previousFields=quotationFields(c,tenant);
    const changed=Object.keys(updates).filter(key=>updates[key]!==String(previousFields[key]??''));
    if(!changed.length)return '';
    const material=['requirement','additional','validity','delivery','completion','warranty','urgency','payment','remarks'];
    const reapproval=c.step===6&&changed.some(key=>material.includes(key));
    const previous={quotationDetails:c.quotationDetails,step:c.step,history:c.history.slice()};
    c.quotationDetails={...c.quotationDetails,[quotationKey(tenant)]:updates};
    if(reapproval)move(c,5);
    log(c,(tenant?'Tenant':'DP World')+' quotation details updated');
    try{await save();}
    catch(error){
      Object.assign(c,previous);
      throw Error('Unable to save quotation details: '+error.message);
    }
    return reapproval?'Details saved. Updated terms require CS approval before submission.':'Quotation details saved.';
  });
}
function quotationDocument(c,tenant) {
  const details=quotationFields(c,tenant);
  const date=details.date.split('-').reverse().join('/');
  const title=tenant?'DPW -TENANT -PROPOSAL':'DPW-EOL-PROPOSAL';
  const logo=globalThis.brand?.abfm || 'abfm.jpg';
  const displayAmount=value=>new Intl.NumberFormat('en-AE',{minimumFractionDigits:2,maximumFractionDigits:2}).format(value);
  const value=total(c);
  const vat=amount(value,.05);
  const row=(label,data)=>'<dt>'+label+'</dt><dd>'+e(data || '–')+'</dd>';
  const headers=tenant?['SN','BOQ Ref Number','Description','Total']:['SN','BOQ Ref Number','Description','Unit','Qty','Unit Price','SubTotal','Total'];
  const lineRows=c.snags.map((s,i)=>{
    const lineTotal=displayAmount(amount(s.rate,s.qty));
    const cells=[i+1,s.ref,s.description];
    if (!tenant) cells.push(s.unit,s.qty,displayAmount(s.rate),lineTotal);
    cells.push(lineTotal);
    return '<tr>'+cells.map(cell=>'<td>'+e(cell)+'</td>').join('')+'</tr>';
  }).join('');
  const totals=[['Total Value',value],['Discount (if applicable)',0],['Total after Discount',value],['5% Value Added Tax (VAT)',vat],['Grand Total, inclusive of VAT',value+vat]];
  return '<section class="quote-sheet '+(tenant?'quote-tenant':'quote-client')+'">'+
    '<div class="quote-heading"><img src="'+e(logo)+'" alt="Al Bonian FM"></div>'+
    '<div class="quote-meta"><dl>'+row('Client Name:',details.client)+row('Property Name:',details.property)+
    (tenant?'':row('Contact Person:',details.contact))+row('Works Location:',details.location)+'</dl>'+
    '<dl>'+row('Ref. No.',details.reference)+row('Date',date)+row('Task ID.',details.task)+'</dl></div>'+
    '<dl class="quote-subject">'+row('Subject:',details.subject)+'</dl>'+
    '<div class="quote-terms"><dl>'+row('Works Requirement:',details.requirement)+row('Additional Information:',details.additional)+'</dl>'+
    '<dl>'+row('Quotation Validity:',details.validity)+row('Materials Delivery Period:',details.delivery)+
    row('Works Completion Period:',details.completion)+row('Warranty (as applicable):',details.warranty)+
    row('Urgency of Works:',details.urgency)+row('Payment Terms:',details.payment)+'</dl></div>'+
    '<table class="quote-lines"><colgroup>'+headers.map(()=>'<col>').join('')+'</colgroup>'+
    '<thead><tr>'+headers.map(header=>'<th scope="col">'+header+'</th>').join('')+'</tr></thead><tbody>'+lineRows+'</tbody></table>'+
    '<table class="quote-totals"><tbody>'+totals.map(([label,number])=>'<tr><th scope="row">'+label+'</th><td>'+displayAmount(number)+'</td></tr>').join('')+'</tbody></table>'+
    '<div class="quote-remarks"><strong>Remarks:</strong><div>'+e(details.remarks)+'</div></div>'+
    '<div class="quote-signatures"><div><strong>Al Bonian FM</strong><span class="quote-sign-line"></span><span>Authorized Signatory · Date: __________</span></div>'+
    '<div><strong>Authorized Signatory</strong><span class="quote-sign-line"></span><span>Signature · Date: __________</span></div></div>'+
    '<div class="quote-footer"><span>Document Code: ABFM-ADM-QUO-001-2022-00<br>Rev. 0</span><span>Classification: Quotation</span><span>Issue No.: 1 Date: 29 Aug. 2022</span></div></section>';
}

function supplierWcrForm(c) {
  const draft=c.wcrDraft||c.supplierWcr;
  const photoFields=c.snags.map((line,i)=>line.result==='Pass'?'':
    '<fieldset><legend>'+e(line.ref)+' · '+e(line.description)+'</legend><p class="meta">'+e(line.qty)+' '+e(line.unit)+' · '+e(line.result||'Pending')+'</p>'+photo(line.before,'Before')+photo(draft?.lines?.[i]?.after||line.after,'Saved after photo')+
    upload('after'+i,'After photo')+
    (draft?.lines[i]?.after||line.after?'<p class="meta">An after photo is saved. Choose a file to replace it.</p>':'')+
    '<label>Work completed / remarks<textarea name="work'+i+'">'+e(draft?.lines[i]?.work||'')+'</textarea></label></fieldset>').join('');
  return form('wcr',field('wcr','Supplier WCR reference','text','value="'+e(draft?.reference||c.wcr||'')+'"')+
    '<label>Report remarks<textarea name="wcrRemarks">'+e(draft?.remarks||'')+'</textarea></label>'+
    field('supplierSign','Supplier signature (type full name)','text','value="'+e(draft?.signature?.name||'')+'"')+
    upload('supplierSignImage','Handwritten signature (optional)')+
    (draft?.signature?.image?'<p class="meta">A signature image is saved.</p>':'')+
    photoFields+button('previewWcr','Save and preview reinspection report'),'Submit supplier WCR for reinspection');
}
async function collectSupplierWcr(c,values,submitting) {
  const previous=c.wcrDraft||c.supplierWcr;
  const reference=String(values.wcr||'').trim();
  if(!reference)throw Error('Enter the supplier WCR reference.');
  const lines=[];
  for(const [i,line] of c.snags.entries()){
    const file=selectedPhoto(values,'after'+i);
    const after=file?.size?await readPhoto(file):previous?.lines[i]?.after||line.after||'';
    if(submitting&&!after&&line.result!=='Pass')throw Error('Add an after photo for '+line.ref+' before submitting.');
    const work=line.result==='Pass'?(previous?.lines[i]?.work||''):String(values['work'+i]||'').trim();
    lines.push({after,work});
  }
  const signer=String(values.supplierSign||'').trim();
  if(submitting&&!signer)throw Error('Enter the supplier signature before submitting.');
  const file=selectedPhoto(values,'supplierSignImage');
  const image=file?.size?await readPhoto(file):previous?.signature?.image||'';
  return {reference,remarks:String(values.wcrRemarks||'').trim(),lines,signature:{name:signer,image}};
}
function reinspectionSignatures(c,submission,verification) {
  const supplier=submission?.signature;
  const engineer=verification?.signature;
  const date=verification?.date?.split('-').reverse().join('/')||'Pending Engineer inspection';
  const signature=(value,label)=>{
    const image=value?.image?'<img class="wcr-signature-image" src="'+e(value.image)+'" alt="'+label+' handwritten signature">':'';
    return '<span>'+e(value?.name||'________________________')+'</span>'+image;
  };
  return '<section class="wcr-signatures"><h3>Reinspection sign-off</h3>'+
    '<p><strong>Date of inspection:</strong> '+e(date)+'</p>'+
    '<p><strong>Authorized Signatory signature:</strong> '+signature(supplier,'Supplier')+'</p>'+
    '<p><strong>ABFM Engineer signature:</strong> '+signature(engineer,'ABFM Engineer')+'</p>'+
    (verification?.engineer?'<p><strong>ABFM Engineer:</strong> '+e(verification.engineer)+'</p>':'')+'</section>';
}
function previewSupplierWcr(c,draft) {
  const dialog=document.createElement('dialog');
  dialog.className='inspection-dialog';
  dialog.setAttribute('aria-labelledby','supplier-wcr-title');
  dialog.innerHTML='<h2 id="supplier-wcr-title">Reinspection report preview</h2>'+
    '<p>Supplier: '+e(c.award)+' · WCR: '+e(draft.reference)+' · Site: '+e(c.site)+'</p>'+
    '<p class="inspection-comment"><strong>Report remarks:</strong> '+e(draft.remarks||'–')+'</p>'+
    rows(['BOQ Ref.','Work details','Before photo','After photo','Supplier remarks'],
      c.snags.map((line,i)=>[e(line.ref),e(line.description),photo(line.before,'Before'),
        photo(draft.lines[i].after,'After')||'Photo pending',e(draft.lines[i].work)]))+
    reinspectionSignatures(c,draft,null)+
    '<p>Draft saved. Return to editing to make changes, then submit it for Engineer reinspection.</p>'+
    '<button type="button">Return to editing</button>';
  document.body.append(dialog);
  dialog.querySelector('button').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
}
function workCompletionReport(c){
  const final=c.step===11,details=quotationFields(c,false),verification=c.reinspectionVerification||{};
  const reportDate=verification.date?.split('-').reverse().join('/')||c.submitted||'';
  const sign=(value,label)=>'<div class="client-wcr-sign"><strong>'+label+'</strong><div class="client-wcr-sign-line">'+(value?.image?'<img src="'+e(value.image)+'" alt="'+label+' signature">':'')+'</div><div>Name: '+e(value?.name||'')+'</div><div>Date: '+e(reportDate)+'</div></div>';
  const framed=(src,label)=>'<figure class="client-wcr-photo">'+(src?'<img src="'+e(src)+'" alt="'+label+'">':'<div class="client-wcr-photo-empty">No photo supplied</div>')+'<figcaption>'+label+'</figcaption></figure>';
  const work=c.snags.map((line,i)=>'<section class="client-wcr-item"><div class="client-wcr-item-description"><strong>'+e(line.ref||String(i+1))+'. '+e(line.description)+'</strong></div>'+
    '<div class="client-wcr-photos">'+framed(line.before,'Before photo')+framed(line.after,'After photo')+'</div>'+
    (c.supplierWcr?.lines?.[i]?.work?'<p class="client-wcr-work"><strong>Work completed:</strong> '+e(c.supplierWcr.lines[i].work)+'</p>':'')+'</section>').join('');
  const abfm=globalThis.brand?.abfm||'abfm.jpg',dpw=globalThis.brand?.dpworld||'';
  return '<section class="client-wcr-sheet"><header class="client-wcr-heading"><img src="'+e(abfm)+'" alt="Al Bonian FM"><h2>WORK COMPLETION REPORT</h2><img class="client-wcr-dpw-logo" src="'+e(dpw)+'" alt="DP World"></header>'+
    '<div class="client-wcr-meta">'+
    '<div><strong>Quotation / Contract Ref #:</strong><span>'+e(details.reference)+'</span><strong>Client:</strong><span>'+e(c.client||'')+'</span><strong>Task ID:</strong><span>'+e(c.inspection||c.reinstatement||c.id)+'</span><strong>Date:</strong><span>'+e(reportDate)+'</span>'+
    '<strong>Monthly Fixed Cost / Variable:</strong><span>Variable</span><strong>Status:</strong><span>'+(final?'100% Completion':'Partial / In Progress')+'</span></div>'+
    '<div><strong>Location:</strong><span>'+e((c.building?c.building+' ':'')+(c.site||''))+'</span><strong>Work Order No:</strong><span>'+e(c.order||'')+'</span>'+
    (final?'<strong>Amount per Client PO / Fixed Monthly Cost:</strong><span>'+money(total(c))+'</span>':'')+
    '<strong>Work Start Date:</strong><span>'+e(c.started||'')+'</span><strong>Work Complete Date:</strong><span>'+e(reportDate)+'</span></div></div>'+
    '<p class="client-wcr-description"><strong>Work description:</strong> '+e(c.request||details.subject)+'</p>'+
    '<h3>Work details</h3>'+work+
    '<section class="client-wcr-approvals"><h3>Approvals</h3><div>'+sign(null,'DP World Representative')+
    sign(verification.signature,'Al Bonian FM Representative')+'</div></section>'+
    '<section class="client-wcr-remarks"><strong>Remarks</strong><p>'+e(c.supplierWcr?.remarks||verification.remarks||'')+'</p></section></section>';
}
function report(c,type,selectedRahatiBid) {
  const inspection = type === 'Inspection report';
  const snag = type === 'Snag report';
  const inspectionExport=inspection||snag;
  const rfqDocument = type === 'RFQ document';
  const tenant=type==='Tenant quotation';
  const quote=tenant||type==='DP World quotation';
  const rahatiPreview=type==='Rahati Client Preview';
  const rahatiBid=rahatiPreview?(selectedRahatiBid||currentRahatiBid(c)):null;
  if(rahatiPreview&&!budgetUplift(c,rahatiBid)){$('error').textContent='The submitted quotation does not match the current scope or has missing prices. Refer to its original attachment.';return;}
  const clientPreview=rahatiBid?{...c,rahatiQuotationDetails:{...c.rahatiQuotationDetails,...(rahatiBid.details||{})}}:null;
  const clientPreviewRates=rahatiBid?rahatiClientRates(c.snags,rahatiBid.rates||[],rahatiBid.customerRates||[]):[];
  const wcr=type.includes('WCR');
  if (quote && !quotationAllowed(c,c.bids[c.awardedBid])) {
    $('error').textContent=priceGateMessage;
    return;
  }
  const heads=['No.','Work details','Before photo','After photo','Supplier remarks','Verified status'];
  const lines=wcr?c.snags.map((s,i)=>[i+1,e(s.description),photo(s.before,'Before'),photo(s.after,'After'),e(c.supplierWcr?.lines[i]?.work||''),e(s.result||'Pending Engineer verification')]):[];
  const dialog=document.createElement('dialog');
  if (inspection||snag||rfqDocument) {
    dialog.classList.add('inspection-dialog');
    dialog.setAttribute('aria-labelledby','inspection-title-0');
  }
  if (quote||rahatiPreview) {
    dialog.classList.add(rahatiPreview?'rahati-quotation-dialog':'quotation-dialog');
    dialog.setAttribute('aria-labelledby',rahatiPreview?'rahati-quote-title':'quote-title');
  }
  if(wcr)dialog.classList.add('work-completion-dialog');
  dialog.innerHTML=(inspection||snag ? '<div class="inspection-document">'+inspectionReport(c,false,snag)+'</div>' : rfqDocument ? '<div class="inspection-document">'+inspectionReport(c,true)+'</div>' : rahatiPreview ? rahatiQuotationDocument(clientPreview,rahatiBid.reference,clientPreviewRates,rahatiBid.template||'detailed',[],true) : quote ? quotationDocument(c,tenant) : wcr ? workCompletionReport(c) : '<h2>'+type+'</h2><p>Client '+e(c.client)+' · Location '+e(c.site)+' · Task ID '+e(c.inspection||c.id)+'</p>'+
    rows(heads,lines))+
    (inspection&&!(operationsMode&&[3,9].includes(c.step))?inspectionEditor(c)+'<button class="edit-quotation secondary" type="button">Edit inspection report</button> <span class="quote-save-status" role="status"></span> ':'')+
    (quote&&c.step<7&&!(operationsMode&&[3,9].includes(c.step))?quotationEditor(quotationFieldSpecs.filter(([key])=>!tenant||key!=='contact'),quotationFields(c,tenant))+'<button class="edit-quotation secondary" type="button">Edit quotation details</button> <span class="quote-save-status" role="status"></span> ':'')+
    '<button class="print">Print / Save PDF</button> '+(rfqDocument?'<button class="excel secondary" type="button">Download Excel (.xlsx)</button> <button class="legacy-excel secondary" type="button">Download Excel — Compatibility (.xls)</button> ':quote||inspectionExport?'<button class="excel secondary" type="button">Download Excel</button> ':'')+
    '<button class="dismiss secondary">Close</button>';
  document.body.append(dialog);
  dialog.querySelector('.print').onclick=()=>{
    if(rahatiPreview&&rahatiBid)return printRahatiQuotation(clientPreview,rahatiBid.reference,'Client',rahatiBid.template||'detailed');
    if(inspectionExport)return printWithDocumentTitle(inspectionReportFilename(inspectionReportNumber(c,snag)));
    printFullPhotos();
  };
  if(inspection&&!(operationsMode&&[3,9].includes(c.step)))attachInspectionEditor(dialog,c);
  if(rfqDocument){
    const legacy=dialog.querySelector('.legacy-excel');
    legacy.onclick=async ()=>{
      legacy.disabled=true;
      try{
        const data=await rfqWorkbookData(dialog);
        const response=await fetch('/api/rfq-xls',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
        if(!response.ok)throw Error((await response.json()).error||'Please retry the export.');
        const blob=await response.blob();
        const url=URL.createObjectURL(blob),link=document.createElement('a');
        link.href=url;link.download='RFQ-'+c.id+'-Compatibility.xls';link.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
      }catch(error){window.alert('Compatibility export failed: '+error.message);}
      finally{legacy.disabled=false;}
    };
    const button=dialog.querySelector('.excel');
    button.onclick=async ()=>{
      button.disabled=true;
      try{downloadExcelFile(await rfqWorkbookData(dialog),'RFQ-'+c.id);}
      catch(error){button.textContent='Retry Excel download';window.alert('RFQ export failed: '+error.message);}
      finally{button.disabled=false;}
    };
  }
  if(inspectionExport){
    dialog.querySelector('.excel').onclick=async event=>{const control=event.currentTarget;control.disabled=true;try{downloadExcelFile(snag?await inspectionWorkbookData(c,true):await clientInspectionWorkbookData(c),inspectionReportFilename(inspectionReportNumber(c,snag)));}catch(error){alert('Inspection Excel export failed: '+error.message);}finally{control.disabled=false;}};
  }
  if(quote){
    dialog.querySelector('.excel').onclick=()=>downloadQuotationExcel(dialog,quotationFields(c,tenant).reference+'-'+(tenant?'Tenant':'DP-World')+'-Quotation',c,tenant);
    if(c.step<7&&!(operationsMode&&[3,9].includes(c.step)))attachQuotationEditor(dialog,c,tenant);
  }
  dialog.querySelector('.dismiss').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
}
function bidComparison(c, useSnagNumbers=false) {
  const latest=currentRahatiBid(c),uplift=budgetUplift(c,latest);
  const summary=uplift?'<p>Combined Rahati actual cost '+money(uplift.budget/100)+' · Combined customer selling '+money(uplift.selling/100)+' · '+((uplift.selling/uplift.budget-1)*100).toFixed(2)+'% uplift'+(uplift.meets?' · Meets pricing target':' · Below pricing target')+'</p>':'';
  const notice=uplift?rahatiBudgetNotice(c,latest.rates,c.snags.map(s=>vendorBudget(s,activeBoq())),latest.customerRates||[]):null;
  const flag=notice?'<p class="'+(notice.over?'error':'meta')+'">Combined target check: '+e(notice.text)+'</p>':'';
  const bidUplifts=new Map(c.bids.map(bid=>[bid,budgetUplift(c,bid)]));
  return summary+flag+caseRows(['Supplier / quotation',useSnagNumbers?'Snag No.':'ABFM Ref.','Vendor Budget','Rahati actual cost / unit','ABFM BOQ Price','Rahati proposed customer price / unit','Pricing check'],c.bids.flatMap(b=>c.snags.map((s,i)=>{
    const rate=b.rates[i], proposed=customerPrice(b,i), changed=b.supplier==='Rahati Bayti'&&changedRate(s,rate), bidUplift=bidUplifts.get(b);
    const quoteRate=changed?'<strong class="error">'+money(rate)+' · Changed</strong>':money(rate);
    return [e(b.supplier+' / '+b.reference),useSnagNumbers?i+1:e(s.ref),Number.isFinite(s.budget)?money(s.budget):'Review',quoteRate,
      isNonBoq(s)?'N/A':Number.isFinite(s.rate)?money(s.rate):'Review',proposed===null?'—':money(proposed),
      !bidUplift?'Unavailable':bidUplift.meets?'Pass':'<strong class="error">Combined price is below target</strong>'];
  })));
}
function recommendAward(c,values){
  if(c.boqCorrection?.status==='pending')throw Error('Review the pending BOQ correction first.');
  const bidIndex=Number(values.bid);
  const bid=c.bids[bidIndex];
  if(!bid)throw Error('Select a quotation to send for CS approval.');
  const snags=c.snags.map((snag,index)=>{
    if(!isNonBoq(snag))return snag;
    const proposed=bid.supplier==='Rahati Bayti'?customerPrice(bid,index):null;
    const rate=proposed??snag.rate;
    if(!Number.isFinite(rate)||rate<=0)throw Error('A positive selling price is required for '+snag.ref+'. Review the selected quotation or the saved snag price.');
    return {...snag,rate};
  });
  if(!quotationAllowed({...c,snags},bid))throw Error(priceGateMessage);
  c.snags=snags;
  c.award=bid.supplier;
  c.awardedBid=bidIndex;
  const reason=String(values.reason||'').trim();
  if(reason)log(c,'Award recommendation · '+reason);
  move(c,5);
}
function boqCorrectionReview(c){
  const history=(c.boqCorrectionHistory||[]).map(x=>'<div class="boq-correction-card"><strong>'+e(x.status==='approved'?'Approved correction':'Rejected correction')+'</strong><p class="'+(x.status==='approved'?'boq-excluded':'')+'">'+e(x.original.ref+' · '+x.original.description+' · '+x.original.qty+' '+x.original.unit)+'</p><p>'+e(x.replacement.ref+' · '+x.replacement.description+' · '+x.qty+' '+x.replacement.unit)+'</p><p>'+e(x.reason)+'</p></div>').join('');
  const p=c.boqCorrection;
  const pending=p?.status==='pending'?'<div class="boq-correction-card"><strong>Pending Rahati BOQ correction</strong><p class="boq-excluded">'+e(p.original.ref+' · '+p.original.description+' · '+p.original.qty+' '+p.original.unit)+'</p><p><strong>Proposed:</strong> '+e(p.replacement.ref+' · '+p.replacement.description+' · '+p.qty+' '+p.replacement.unit)+'</p><p>Approved vendor budget: '+money(p.replacement.budget)+' · Actual proposed rate: '+money(p.actualRate)+' · ABFM selling rate: '+money(p.replacement.rate)+'</p><p>'+e(p.reason)+'</p>'+([3,4].includes(c.step)&&!c.bids.length&&!c.award?'<form id="boqCorrectionReview"><label>Decision<select name="decision"><option value="approve">Approve replacement</option><option value="reject">Reject replacement</option></select></label>'+optionalField('reason','Review remarks (optional)')+'<button type="submit">Record BOQ correction decision</button></form>':'')+'</div>':'';
  return pending||history?'<section><h2>BOQ corrections</h2>'+pending+history+'</section>':'';
}
function contractorRemarksReview(c){
  const bid=c.bids[c.awardedBid]||c.bids.filter(b=>b.supplier==='Rahati Bayti').at(-1);
  if(!bid?.contractorRemarks?.some(Boolean))return '';
  return '<section><h3>Contractor remarks · '+e(bid.reference)+'</h3>'+bid.contractorRemarks.map((remark,i)=>remark?'<p class="contractor-remark"><strong>'+e(c.snags[i]?.ref||'Item '+(i+1))+':</strong> '+e(remark)+'</p>':'').join('')+'</section>';
}
function receivedQuoteDetails(c,bid){
  const price=value=>Number.isFinite(value)?money(value):'—';
  const hasCustomScope=c.snags.some(isNonBoq);
  const showProposedPrice=bid?.supplier==='Rahati Bayti'&&hasCustomScope;
  const uplift=budgetUplift(c,bid);
  const submitted=bid&&Number.isFinite(bid.total)
    ?'<p><strong>Submitted actual quotation total:</strong> '+price(bid.total)+' before VAT</p>':'';
  const pricing=uplift?'<p class="'+(uplift.meets?'meta':'error')+'">Combined customer selling price: '+price(uplift.selling/100)+
    ' · '+(uplift.meets?'Meets the pricing target':'Below the pricing target')+'</p>':'';
  const target=uplift&&bid.supplier==='Rahati Bayti'?Math.floor(uplift.selling*1000/1211):null;
  const targetStatus=target===null?'':'<p class="'+(uplift.budget>target?'error':'meta')+'">Rahati target budget: '+price(target/100)+
    ' · '+(uplift.budget>target?'Above target':'Within target')+'</p>';
  if(!c.snags.length)return submitted+pricing+targetStatus+'<p class="meta">No snag items recorded.</p>';
  const headings=['Snag No.','Reference and scope','Qty',...(bid?['Vendor budget / unit','Supplier rate / unit','ABFM BOQ price / unit']:[]),
    ...(showProposedPrice?['Rahati proposed client price / unit']:[])];
  const lines=c.snags.map((snag,index)=>{
    const nonBoq=isNonBoq(snag);
    const evidence=photo(snag.before,'Before')+photo(snag.after,'After');
    const scope='<strong>'+e(snag.ref||'Custom scope')+'</strong>'+
      (nonBoq?' <span class="nonboq-badge">NON-BOQ</span>':'')+'<br>'+e(snag.description)+
      (snag.notes?'<br>'+e(snag.notes):'')+(bid?.contractorRemarks?.[index]?'<p class="contractor-remark"><strong>Contractor remarks:</strong> '+e(bid.contractorRemarks[index])+'</p>':'')+(evidence?'<details><summary>Photos</summary>'+evidence+'</details>':'');
    const rate=bid?.rates?.[index];
    const supplierRate=Number.isFinite(rate)&&bid.supplier==='Rahati Bayti'&&changedRate(snag,rate)
      ?'<strong class="error">'+price(rate)+' · Changed</strong>':price(rate);
    return [index+1,scope,e(snag.qty)+' '+e(snag.unit),
      ...(bid?[price(snag.budget),supplierRate,nonBoq?'—':price(approvedClientBoqRate(snag))]:[]),
      ...(showProposedPrice?[price(customerPrice(bid,index))]:[])];
  });
  return submitted+pricing+targetStatus+caseRows(headings,lines);
}
function findScopes(catalog,query) {
  const normalize=text=>String(text).normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'');
  const ignored=new Set(['a','an','and','for','in','of','the','to']);
  const words=normalize(query).match(/[\p{L}\p{N}]+/gu)||[];
  const terms=[...new Set(words.filter(word=>!ignored.has(word)).map(word=>word.length>3?word.replace(/s$/,''):word))];
  if(!terms.length)return {matches:[],partial:false};
  const ranked=catalog.map(line=>{
    const description=normalize(line.description);
    return {line,score:terms.filter(term=>description.includes(term)).length};
  }).filter(match=>match.score>0);
  const exact=ranked.filter(match=>match.score===terms.length);
  if(exact.length)return {matches:exact.map(match=>match.line),partial:false};
  const highest=Math.max(0,...ranked.map(match=>match.score));
  return {matches:ranked.filter(match=>match.score===highest).map(match=>match.line),partial:true};
}
function propertyDetailsEditor(c){return '<details class="case-information-editor"><summary>Edit building, tenant and property / unit</summary>'+form('propertyDetails',field('site','Property / unit','text','maxlength="300" value="'+e(c.site||'')+'"')+optionalField('building','Building name','text','maxlength="200" value="'+e(c.building||'')+'"')+optionalField('tenantName','Tenant name','text','maxlength="200" value="'+e(c.tenantName||'')+'"'),'Save property details')+'</details>';}
function caseInformationEditor(c){
  if(operationsMode&&[3,9,11].includes(c.step))return ''; // property editor remains available separately
  return '<details class="case-information-editor"><summary>Edit case information</summary>'+
    '<p class="meta">Update the client and property details or CAFM task IDs. Saving records the change in the case history.</p>'+
    form('caseInformation',
      field('client','Client name','text','maxlength="200" value="'+e(c.client||'')+'"')+
      field('site','Property / unit','text','maxlength="300" value="'+e(c.site||'')+'"')+
      optionalField('tenantName','Tenant name','text','maxlength="200" value="'+e(c.tenantName||'')+'"')+
      optionalField('building','Building name','text','maxlength="200" value="'+e(c.building||'')+'"')+
      optionalField('contact','Requester / contact','text','maxlength="200" value="'+e(c.contact||'')+'"')+
      '<label>Request details<textarea name="request" maxlength="5000">'+e(c.request||'')+'</textarea></label>'+
      optionalField('inspection','Inspection CAFM task ID','text','maxlength="100" value="'+e(c.inspection||'')+'"')+
      optionalField('reinstatement','Reinstatement CAFM task ID','text','maxlength="100" value="'+e(c.reinstatement||'')+'"'),
      'Save case information')+'</details>';
}
function adminRfqIssuedView(c){
  const lines=c.snags.map((snag,index)=>[
    index+1,
    isNonBoq(snag)?'<strong class="nonboq-badge">NON-BOQ CUSTOM SCOPE</strong>':'BOQ',
    e(snag.ref||'—'),e(snag.description||''),e(snag.unit||'—'),e(snag.qty??'—'),photo(snag.before,'Before')
  ]);
  return '<section class="admin-rfq-issued"><h3>RFQ issued to Rahati Bayti</h3>'+
    (c.tenantName?'<p><strong>Tenant name:</strong> '+e(c.tenantName)+'</p>':'')+
    '<p class="meta">Review the same confirmed scope, quantities and photos issued to Rahati.</p>'+
    caseRows(['Snag No.','Line type','Reference','Scope of work','Unit','Qty','Before photo'],lines)+'</section>';
}
function caseSearchText(c){
  const snagTerms=(c.snags||[]).flatMap(item=>[item.ref,item.description,item.notes]);
  const quoteTerms=(c.bids||[]).flatMap(item=>[item.reference,item.supplier]);
  const historyTerms=(c.history||[]).map(item=>item.event);
  return [c.id,c.reference,c.tenantName,c.building,c.site,c.client,c.contact,c.request,
    c.quotationReference,c.inspection,c.reinstatement,c.order,c.ordered,steps[c.step],
    c.searchTerms,...snagTerms,...quoteTerms,...historyTerms].filter(Boolean).join(' ').toLocaleLowerCase();
}
function casePageSize(){
  const columns=Number.parseInt(getComputedStyle($('cases')).getPropertyValue('--case-columns'),10)||5;
  return columns*2;
}
function render() {
  const search=$('caseSearch'),stageFilter=$('caseStageFilter');
  const query=search.value.trim().toLocaleLowerCase(),stage=stageFilter.value;
  search.oninput=()=>{casePage=0;render();};
  stageFilter.onchange=()=>{casePage=0;render();};
  const visible=cases.map((c,i)=>({c,i})).filter(({c})=>
    (!stage||String(c.step)===stage)&&caseSearchText(c).includes(query));
  for(const id of [...markedForDeletion])if(!cases.some(c=>c.id===id))markedForDeletion.delete(id);
  const pageSize=casePageSize(),pageCount=Math.max(1,Math.ceil(visible.length/pageSize));
  renderedCasePageSize=pageSize;
  casePage=Math.max(0,Math.min(casePage,pageCount-1));
  const start=casePage*pageSize,pageCases=visible.slice(start,start+pageSize);
  $('cases').innerHTML=visible.length?pageCases.map(({c})=>'<div class="case-row">'+(operationsMode?'':'<label class="case-select"><input type="checkbox" value="'+e(c.id)+'" '+(markedForDeletion.has(c.id)?'checked':'')+' aria-label="Select '+e(caseLabel(c))+' for deletion">Delete</label>')+'<button type="button" class="secondary" data-stage="'+e(steps[c.step])+'" data-case-id="'+e(c.id)+'" '+(selected===c.id?'aria-current="true"':'')+'>'+e([c.id,c.tenantName,c.building,c.site,steps[c.step]].filter(Boolean).filter((value,index,array)=>array.indexOf(value)===index).join(' · '))+'</button></div>').join(''):'<p class="meta case-empty">No cases match these search filters.</p>';
  $('cases').onclick=event=>{const button=event.target.closest?.('button[data-case-id]');if(!button||writePending)return;selected=button.dataset.caseId;formEdited=false;render();};
  document.querySelectorAll('.case-select input').forEach(box=>box.onchange=()=>{box.checked?markedForDeletion.add(box.value):markedForDeletion.delete(box.value);render();});
  const pagination=$('casePagination');
  if(visible.length){
    const first=start+1,last=Math.min(start+pageSize,visible.length);
    pagination.innerHTML='<span class="case-page-summary">Showing '+first+'–'+last+' of '+visible.length+' cases · 2 rows per page</span>'+
      (pageCount>1?'<button type="button" class="secondary" data-page="'+(casePage-1)+'" '+(casePage===0?'disabled':'')+'>Previous</button>'+
      '<span aria-live="polite">Page '+(casePage+1)+' of '+pageCount+'</span>'+
      '<button type="button" class="secondary" data-page="'+(casePage+1)+'" '+(casePage===pageCount-1?'disabled':'')+'>Next</button>':'');
  }else pagination.replaceChildren();
  pagination.onclick=event=>{const button=event.target.closest?.('button[data-page]');if(!button||button.disabled)return;casePage=Number(button.dataset.page);render();};
  const deleteButton=$('deleteSelected');
  deleteButton.hidden=operationsMode||markedForDeletion.size===0;
  deleteButton.textContent='Delete selected ('+markedForDeletion.size+')';
  deleteButton.onclick=async()=>{
    const ids=[...markedForDeletion];
    if(!ids.length)return;
    if(!window.confirm('Permanently delete '+ids.length+' selected case(s), including their attached and generated documents? This cannot be undone.\\n\\n'+ids.join(', ')))return;
    deleteButton.disabled=true;
    try{
      const result=await stateRequest('/api/delete-cases','PUT',{revision,caseIds:ids});
      markedForDeletion.clear();acceptState(compactWriteResult(result));
      $('syncStatus').textContent='Deleted '+ids.length+' case(s) and unreferenced attachments.';
    }catch(error){$('syncStatus').textContent=error.message;}
    finally{deleteButton.disabled=false;render();}
  };
  $('new').onclick=()=>{search.value='';stageFilter.value='';casePage=0;selected=undefined;render();};
  const catalog=activeBoq();
  $('new').disabled=false;
  $('boqFile').disabled=false;
  $('boqStatus').textContent=catalog.length?catalog.length+' BOQ lines loaded':'Upload the approved consolidated BOQ.';
  $('boqFile').onchange=async event=>{
    try{
      const imported=await importBoq(event.target.files[0]);
      await save('/api/state',{cases,catalog:imported});
    }catch(error){$('boqStatus').textContent=error.message;}
    finally{event.target.value='';}
  };
  const c=cases.find(item=>item.id===selected);
  if((query||stage)&&!visible.length){$('detail').innerHTML='<article><p>No cases match these search filters.</p></article>';return;}
  if((query||stage)&&c&&!visible.some(({c:item})=>item.id===c.id)){$('detail').innerHTML='<article><p>Select a case from the current search results.</p></article>';return;}
  if(!c){
    $('detail').innerHTML='<article><h1>New request</h1><p class="error" id="error" role="alert"></p>'+
      form('intake',field('client','Client')+field('site','Property / unit')+'<label>Building name<input name="building"></label>'+optionalField('tenantName','Tenant name','text','maxlength="200"')+field('contact','Requester / contact')+field('request','Request details')+
      '<label>Inspection CAFM task ID<input name="inspection"></label><label>Reinstatement CAFM task ID<input name="reinstatement"></label>','Register request')+'</article>';
    bind('intake',values=>{
      const ids=[values.inspection,values.reinstatement].map(x=>x.trim()).filter(Boolean);
      if (cases.some(item=>[item.inspection,item.reinstatement].some(x=>ids.includes(x)))) throw Error('This CAFM task is already linked.');
      const id='SG-'+crypto.randomUUID().slice(0,8).toUpperCase();
      const item={...values,id,step:0,snags:[],bids:[],history:[]};
      log(item,'Client request registered'); cases.push(item); selected=id;
    }); return;
  }
  if(c.summaryOnly){$('detail').innerHTML='<article><p role="status">Loading case details…</p></article>';openCaseDetails(c.id);return;}
  const earlyInspection=c.step===0||c.step===1;
  const locked=operationsMode&&[3,9].includes(c.step);
  let panel='';
  if(c.step===0)panel=form('assign',field('engineer','ABFM Engineer')+optionalField('engineerEmail','Additional engineer email (optional)','email')+field('date','Inspection date','date'),'Assign inspection');
  if(c.step===1)panel=form('snag',select('scopeType','Line item type',['BOQ item','Non-BOQ item'])+
    '<div id="boqScopeFields">'+field('scopeSearch','Search BOQ scope by description','search','placeholder="e.g. replace floor tiles" autocomplete="off"')+
    '<input type="hidden" name="scopeMatch"><p id="scopeStatus" class="meta" role="status"></p><div id="scopeResults" class="scope-results" aria-label="Matching BOQ scopes"></div>'+
    field('ref','ABFM BOQ reference','text','readonly')+'<div id="ratePreview" class="meta"></div>'+field('unit','Unit of measure')+'</div>'+
    '<div id="nonBoqFields" hidden>'+field('customDescription','Non-BOQ work description')+field('customUnit','Unit of measure')+
    optionalField('customRate','ABFM BOQ Price (AED) · optional during snagging','number','min="0.01" max="100000000" step=".01"')+
    '<p class="meta">Rahati’s minimum 21.1% uplift target compares the complete client and actual quotations.</p></div>'+
    field('qty','Measured quantity','number','min=".01" step=".01"')+upload('before','Before photo')+field('notes','Observation / recommended work'),'Add confirmed snag')+(c.snags.length?button('confirm','Publish inspection and confirm snags'):button('no-work','Publish inspection · no reinstatement required'));
  if(c.step===2)panel=confirmedSnagEditor(c)+(c.snags.length?form('rfq',field('deadline','Quote deadline','date')+field('instructions','Site instructions'),'Record RFQ to Rahati Bayti and Guardian'):'');
  if(c.step===4){
    const quotationEntry=
      form('bid',select('supplier','Supplier',suppliers)+field('reference','Quotation reference')+
      '<p id="bidBudgetStatus" class="meta" role="status"></p>'+
      c.snags.map((s,i)=>field('rate'+i,(isNonBoq(s)?'Rahati actual cost · ':'Supplier rate · ')+ 'BOQ S.N. '+e(boqSerial(s,i))+' · '+e(s.ref),'number','min="0" max="100000000" step=".01"')+(isNonBoq(s)?field('customerRate'+i,'Rahati proposed customer price · '+e(s.ref),'number','min="0" max="100000000" step=".01"'):'')).join('')+
      '<p id="rahatiTargetNotice" class="meta" role="status" aria-live="polite"></p>'+
      '<div id="rahatiPrintOptions"><label>Rahati quotation format<select name="rahatiTemplate"><option value="detailed">Detailed RFQ and rectification</option><option value="standard">Standard service quotation</option></select></label>'+
      button('previewRahati','Preview Rahati quotation')+'</div>','Record quotation revision');
    const quotationImport=form('vendorReturn',field('quotation','Previously issued Rahati quotation','file','accept=".pdf,.json,application/pdf,application/json"'),'Import Rahati quotation');
    panel='<section><h2>Review quotation</h2>';
    if(c.bids.length){
      // Submissions are appended in chronological order; review the newest by default.
      // Preserve every older submission for deliberate historical review.
      const latestBidIndex=c.bids.length-1;
      const bidOptions=c.bids.map((bid,index)=>{
        const repeated=c.bids.some((other,otherIndex)=>otherIndex!==index&&other.supplier===bid.supplier&&other.reference===bid.reference);
        const version=repeated?' · Submission '+(c.bids.slice(0,index+1).filter(other=>other.supplier===bid.supplier&&other.reference===bid.reference).length):'';
        return '<option value="'+index+'"'+(index===latestBidIndex?' selected':'')+'>'+e(bid.supplier+' · '+bid.reference+version)+'</option>';
      }).join('');
      panel+=form('award','<label>Quotation for review and approval<select name="bid">'+bidOptions+'</select></label>'+
        '<div id="receivedQuoteDetails">'+receivedQuoteDetails(c,c.bids[latestBidIndex])+'</div>'+
        '<div class="case-report-actions">'+button('viewReceivedQuote','View Rahati quotation')+' '+
        button('receivedClientPreview','Preview ABFM client prices')+' '+button('quoteSummary','Download quotation summary · Excel')+'</div>'+
        optionalField('reason','Award justification (optional)'),'Send to CS approval');
    }else{
      panel+='<p class="meta">No supplier quotation recorded.</p>'+receivedQuoteDetails(c);
    }
    panel+='<details'+(c.bids.length?'':' open')+'><summary>Record or import a quotation</summary>'+
      quotationEntry+quotationImport+'</details></section>';
  }
  if(c.step===5)panel=form('cs',field('approver','CS approver'),'Record CS approval')+(operationsMode&&c.bids.some(b=>b.supplier==='Rahati Bayti')?form('rejectCs',field('reason','Reason for quotation resubmission'),'Reject quotation · request Rahati resubmission'):'');
  if(c.step===6)panel=form('send',field('submission','Client submission reference'),'Record submission to client');
  if(c.step===7)panel=form('authorize',field('approval','Client approval reference')+field('order','PO / work order')+field('ordered','Order confirmation date','date')+
    (duration(total(c))===null?field('days','Agreed calendar days','number','min="1" step="1"'):'<p>Maximum '+duration(total(c))+' days from order confirmation</p>'),'Record approval and authorize work');
  if(c.step===8)panel=form('start',field('started','Actual start date','date'),'Start execution');
  if(c.step===9)panel=locked?'<section><h2>Work in progress</h2><p class="status">Locked · Under '+e(c.award||'supplier')+'</p><p class="meta">Read-only until the supplier submits the work completion report.</p>'+caseRows(['Reference','Scope of work','Qty','Before photo','After photo','Verification'],c.snags.map(s=>[e(s.ref),e(s.description),e(s.qty)+' '+e(s.unit),photo(s.before,'Before'),photo(s.after,'After'),e(s.result||'Pending')]))+'</section>':supplierWcrForm(c);
  if(c.step===10)panel=form('verify',field('inspector','Reinspecting ABFM Engineer','text','value="'+e(c.engineer||'')+'"')+
    field('inspectionDate','Date of inspection','date')+field('engineerSign','ABFM Engineer signature (type full name)')+
    upload('engineerSignImage','Handwritten signature (optional)')+c.snags.map((s,i)=>s.result==='Pass'?'':select('result'+i,'Decision · '+e(s.ref),['Pass','Failed','Partial'])).join('')+'<label>Engineer remarks<textarea name="remarks"></textarea></label>','Record verification');
  if(c.step===3)panel=(locked?'<p class="status">Locked · Under Rahati Bayti</p>':'')+adminRfqIssuedView(c);
  const rollbackPanel=!operationsMode&&c.step>0
    ?'<details class="admin-rollback"><summary>Admin: return this case to an earlier step</summary><form id="rollback"><label>Target step<select name="targetStep" required>'+steps.slice(0,c.step).map((name,index)=>'<option value="'+index+'">'+e(name)+'</option>').join('')+'</select></label>'+field('reason','Reason for returning the case')+'<button>Return case</button></form></details>'
    :'';
  const summary=[c.id,c.tenantName,c.building,c.client,c.contact].filter(value=>value&&value!==c.site);
  const cafmTasks=[...new Set([c.inspection,c.reinstatement].filter(Boolean))];
  const pricing=c.step!==4&&c.step!==9&&c.bids.length?(earlyInspection
    ?'<details><summary>Supplier rate comparison</summary>'+bidComparison(c,true)+'</details>'
    :'<h3>Supplier rate comparison</h3>'+bidComparison(c)):'';
  $('detail').innerHTML='<article><h1>'+e(c.site)+'</h1>'+propertyDetailsEditor(c)+caseInformationEditor(c)+
    '<p class="meta">'+[...new Set(summary)].map(e).join(' · ')+'</p>'+
    (c.quotationReference?'<p class="meta">Quotation reference '+e(c.quotationReference)+'</p>':'')+
    (c.request?'<p>'+e(c.request)+'</p>':'')+
    (cafmTasks.length?'<p class="meta">CAFM '+cafmTasks.map(e).join(' / ')+'</p>':'')+
    '<ol class="steps">'+steps.map((s,i)=>'<li data-stage="'+e(s)+'" '+(i===c.step?'aria-current="step"':'')+'>'+s+'</li>').join('')+'</ol>'+
    (c.noWork?'<p>No reinstatement required.</p>':'')+'<p class="error" id="error" role="alert"></p>'+
    (earlyInspection?'<h2>Inspection</h2>':'') +panel+boqCorrectionReview(c)+(c.step!==4?contractorRemarksReview(c):'')+
    (earlyInspection?'<h3>Snag items</h3>':'')+
    (c.snags.length&&c.step!==3&&c.step!==4&&c.step!==9?caseRows([...(earlyInspection?['Snag No.']:[]),'Line type','Reference','Scope','Qty','Evidence','Verification',...(c.step===1||c.step===2?['Actions']:[])],c.snags.map((s,i)=>[...(earlyInspection?[i+1]:[]),isNonBoq(s)?'<strong class="nonboq-badge">NON-BOQ CUSTOM SCOPE</strong>':'BOQ',e(s.ref),e(s.description)+'<br>'+e(s.notes)+(s.source==='Non-BOQ'?(!Number.isFinite(s.rate)?'<br><span class="meta">ABFM selling price can be entered before quotation approval.</span>':''):(!Number.isFinite(s.rate)||!Number.isFinite(s.budget)?'<br><strong class="error">BOQ pricing needs review before RFQ</strong>':'')),s.qty+' '+e(s.unit),photo(s.before,'Before')+photo(s.after,'After'),e(s.result||'Pending'),...(c.step===1?['<div class="assigned-snag-actions">'+button('editAssignedSnag'+i,'Edit')+button('deleteAssignedSnag'+i,'Delete')+'</div>']:c.step===2?[confirmedSnagRowEditor(s,i)]:[])])):(earlyInspection?'<p class="meta">No snag items recorded.</p>':''))+
    pricing+
    (c.step>=4&&c.bids.some(b=>b.supplier==='Rahati Bayti'&&b.manualAttachment?.data)?'<div class="case-report-actions">'+button('manualRahatiPersistent','Download submitted manual Rahati quotation')+'</div>':'')+
    (c.step===5?'<details><summary>Documents and quotations</summary>':'')+
    '<div class="case-report-actions">'+(c.published||(c.step===1&&c.snags.length)?button('inspectionReport','Inspection report')+' ':'')+
    (c.snags.length?button('snagReport','Snag report')+' ':'')+
    (c.published&&c.snags.length?button('rfqDocument','RFQ Document · PDF / Excel')+' ':'')+
    (c.step===4?'':c.bids.filter(bid=>bid.supplier==='Rahati Bayti').map((bid,index,all)=>(c.step===5||c.step===9)&&bid!==(c.bids[c.awardedBid]?.supplier==='Rahati Bayti'?c.bids[c.awardedBid]:all.at(-1))?'':button('actualRahatiQuote'+index,'Actual Rahati quotation · '+e(bid.reference))+' ').join(''))+
    (c.award?button('clientQuote','DP World quotation · Print PDF')+' '+button('tenantQuote','Tenant quotation · Print PDF')+' ':'')+
    (c.bids.length&&c.step!==3&&c.step!==4&&c.step!==5&&c.step!==9?button('quoteSummary','Download quotation summary · Excel')+' ':'')+
     (c.step!==4&&c.step!==9&&hasRahatiClientPreview(c)?button('rahatiClientPreview','Preview Rahati Client · Print PDF')+' ':'')+
    
    (c.wcr?button('completion',c.step===11?'Final WCR':'Partial / draft WCR'):'')+ '</div>'+(c.step===5?'</details>':'')+rollbackPanel+
    '<details><summary>Activity history</summary><ul>'+c.history.map(h=>'<li>'+e(new Date(h.time).toLocaleString('en-AE',{timeZone:'Asia/Dubai'}))+' · '+e(h.event)+'</li>').join('')+'</ul></details></article>';
  const manualButton=$('manualRahatiPersistent');
  if(manualButton)manualButton.onclick=()=>{const awarded=c.bids[c.awardedBid];const bid=awarded?.supplier==='Rahati Bayti'&&awarded.manualAttachment?.data?awarded:c.bids.filter(b=>b.supplier==='Rahati Bayti'&&b.manualAttachment?.data).at(-1);if(bid)downloadRahatiManualAttachment(bid.manualAttachment);};
  const correctionReviewForm=$('boqCorrectionReview');
  if(correctionReviewForm)correctionReviewForm.onsubmit=async event=>{
    event.preventDefault();
    const values=Object.fromEntries(new FormData(correctionReviewForm));
    const control=correctionReviewForm.querySelector('button');
    if(writePending)return;
    writePending=true;control.disabled=true;
    try{
      const result=await stateRequest('/api/boq-correction-review','PUT',{caseId:c.id,revision,decision:values.decision,reason:values.reason});
      acceptState(compactWriteResult(result));$('syncStatus').textContent='BOQ correction decision saved.';
    }catch(error){$('error').textContent=error.message;}
    finally{writePending=false;control.disabled=false;}
  };
  const propertyForm=$('propertyDetails');
  if(propertyForm)propertyForm.onsubmit=async event=>{
    event.preventDefault();if(writePending)return;writePending=true;const control=propertyForm.querySelector('button');control.disabled=true;
    try{const values=Object.fromEntries(new FormData(propertyForm));const result=await stateRequest('/api/case-metadata','PUT',{caseId:c.id,revision,values});acceptState(compactWriteResult(result));$('syncStatus').textContent='Property details saved.';}
    catch(error){$('error').textContent=error.message;}finally{writePending=false;control.disabled=false;}
  };
  bind('caseInformation',values=>{
    const keys=operationsMode&&[3,9,11].includes(c.step)?['site','tenantName','building']:['client','site','tenantName','building','contact','request','inspection','reinstatement'];
    const updates=Object.fromEntries(keys.map(key=>[key,String(values[key]||'').trim()]));
    if(!(updates.client??c.client)||!updates.site)throw Error('Client name and property / unit are required.');
    const ids=[updates.inspection??c.inspection,updates.reinstatement??c.reinstatement].filter(Boolean);
    if(cases.some(item=>item.id!==c.id&&[item.inspection,item.reinstatement].some(value=>ids.includes(String(value||'').trim())))){
      throw Error('This CAFM task ID is already linked to another case.');
    }
    const changed=Object.keys(updates).filter(key=>String(c[key]||'')!==updates[key]);
    if(!changed.length)return;
    Object.assign(c,updates);
    log(c,'ABFM updated case information · '+changed.join(', '));
  });
  if ($('snag')) {
    const fields=$('snag').elements;
    const resultList=$('scopeResults');
    const status=$('scopeStatus');
    const applyScope=line=>{
      fields.scopeMatch.value=line?.ref||'';
      fields.ref.value=line?.ref||'';
      fields.unit.value=line?.unit||'';
      fields.unit.readOnly=Boolean(line?.unit);
      $('ratePreview').textContent=line
        ? line.description+' · Vendor Budget '+(Number.isFinite(line.budget)?money(line.budget):'requires review')+' · ABFM BOQ Price '+(Number.isFinite(line.rate)?money(line.rate):'requires review')
        : '';
      for(const button of resultList.children)button.setAttribute('aria-pressed',String(button.dataset.ref===line?.ref));
    };
    const showMatches=()=>{
      applyScope(null);
      resultList.replaceChildren();
      const query=fields.scopeSearch.value.trim();
      const {matches,partial}=findScopes(catalog,query);
      const demoHint=!catalog.length?' Import the approved BOQ to search scopes.':'';
      status.textContent=matches.length
        ? matches.length+(partial?' related scope(s). Select the correct line.':' matching scope(s).')+demoHint
        : (query?'No matching scope. Try a shorter phrase.':'Type a few words from the scope.')+demoHint;
      for(const line of matches.slice(0,30)){
        const result=document.createElement('button');
        result.type='button';
        result.className='secondary';
        result.dataset.ref=line.ref;
        result.setAttribute('aria-pressed','false');
        result.textContent=line.description+' · '+line.ref+(line.unit?' · '+line.unit:'');
        result.onclick=()=>applyScope(line);
        resultList.append(result);
      }
      if(matches.length>30)status.textContent+=' Showing the first 30. Refine the search to narrow the list.';
      if(matches.length===1&&!partial)applyScope(matches[0]);
    };
    fields.scopeSearch.addEventListener('input',showMatches);
    fields.scopeSearch.addEventListener('keydown',event=>{
      if(event.key==='Enter'){
        event.preventDefault();
        resultList.firstElementChild?.focus();
      }
    });
    const boqGroup=$('boqScopeFields'),customGroup=$('nonBoqFields');
    const setScopeType=()=>{
      const custom=fields.scopeType.value==='Non-BOQ item';
      boqGroup.hidden=custom;customGroup.hidden=!custom;
      for(const control of boqGroup.querySelectorAll('input,select,textarea'))control.disabled=custom;
      for(const control of customGroup.querySelectorAll('input,select,textarea'))control.disabled=!custom;
      if(custom){applyScope(null);resultList.replaceChildren();status.textContent='Enter the non-BOQ scope and ABFM selling rate.';}
      else showMatches();
    };
    fields.scopeType.addEventListener('change',setScopeType);
    setScopeType();
    restoreInspectionDraft(c,fields,setScopeType,applyScope);
  }
  if ($('bid')) {
    const fields=$('bid').elements;
    const inputs=c.snags.map((_,i)=>fields['rate'+i]);
    const customerInputs=c.snags.map((s,i)=>isNonBoq(s)?fields['customerRate'+i]:null);
    const budgets=c.snags.map(s=>vendorBudget(s,catalog));
    const drafts=new Map();
    let supplier=fields.supplier.value;
    const latestBid=name=>c.bids.findLast(bid=>bid.supplier===name);
    const updateTargetNotice=()=>{
      const notice=$('rahatiTargetNotice');
      notice.hidden=supplier!=='Rahati Bayti';
      if(notice.hidden){notice.textContent='';return;}
      const result=rahatiBudgetNotice(c,inputs.map(input=>readRate(input.value)),budgets,customerInputs.map(input=>input?readRate(input.value):null));
      notice.classList.toggle('error',result.over);
      notice.textContent=result.text;
    };
    const loadRates=()=>{
      const rahati=supplier==='Rahati Bayti';
      $('rahatiPrintOptions').hidden=!rahati;
      const prior=latestBid(supplier);
      const saved=quotationScopeAligned(c.snags,prior)?prior:null;
      const draft=drafts.get(supplier);
      fields.reference.value=draft?.reference??saved?.reference??'';
      inputs.forEach((input,i)=>{
        input.value=draft?.rates[i]??saved?.rates[i]??(rahati?budgets[i]??'':'');
        if(customerInputs[i]){
          const client=customerInputs[i];
          delete client.dataset.manualClientRate;
          delete client.dataset.suggested;
          if(draft||saved)retainClientRate(client,draft?draft.customerRates?.[i]:saved.customerRates?.[i]);
          else {
            client.value='';
            if(rahati)suggestClientRate(client,readRate(input.value));
          }
          customerInputs[i].parentElement.hidden=!rahati;
          customerInputs[i].disabled=!rahati;
        }
      });
      const missing=budgets.filter(rate=>rate===null).length;
      $('bidBudgetStatus').textContent=saved
        ? 'Saved quotation '+saved.reference+' · '+money(saved.total)+' before VAT. Edit the rates to record a new revision.'
        : rahati
          ? 'Rates start from Vendor Budget and can be edited.'+(missing?' '+missing+' line(s) have no single usable Vendor Budget. Check the workbook.':'')
          : 'Enter the rates quoted by '+supplier+'.';
      updateTargetNotice();
    };
    inputs.forEach((input,i)=>input.addEventListener('input',()=>{
      const client=customerInputs[i];
      if(supplier==='Rahati Bayti')suggestClientRate(client,readRate(input.value));
      updateTargetNotice();
    }));
    customerInputs.filter(Boolean).forEach(input=>{const edited=()=>{markClientRateManual(input);updateTargetNotice();};input.addEventListener('input',edited);input.addEventListener('change',edited);});
    fields.supplier.onchange=()=>{
      drafts.set(supplier,{reference:fields.reference.value,rates:inputs.map(input=>input.value),customerRates:customerInputs.map(input=>input?.value??null)});
      supplier=fields.supplier.value;
      loadRates();
    };
    loadRates();
  }
  if ($('previewRahati')) $('previewRahati').onclick=()=>showRahatiQuotation(c,$('bid'));
  bind('vendorReturn',v=>importRahatiBid(c,v.quotation));
  if(c.step===2)c.snags.forEach((snag,index)=>{
    bind('confirmedSnag'+index,async values=>{
      if(c.step!==2)throw Error('Snag points can only be changed before RFQ issuance.');
      const description=String(values.description||'').trim(),unit=String(values.unit||'').trim(),qty=Number(values.qty);
      if(!description||!unit||!Number.isFinite(qty)||qty<=0)throw Error('Enter a valid work description, unit and quantity.');
      const beforeFile=selectedPhoto(values,'before');const before=beforeFile?.size?await readPhoto(beforeFile):snag.before;
      const oldQuoteRefs=c.bids.map(bid=>bid.reference).filter(Boolean);
      Object.assign(snag,{description,unit,qty,notes:String(values.notes||'').trim(),before});
      if(oldQuoteRefs.length){c.bids=[];delete c.award;delete c.awardedBid;delete c.quoteResubmissionRequested;}
      log(c,'Updated confirmed snag '+snag.ref+(oldQuoteRefs.length?' before RFQ; prior quotations cleared ('+oldQuoteRefs.join(', ')+')':''));
    });
    bind('deleteConfirmedSnag'+index,()=>{
      if(c.step!==2)throw Error('Snag points can only be changed before RFQ issuance.');
      if(!window.confirm('Delete '+snag.ref+' from the confirmed snag list?'))return;
      const oldQuoteRefs=c.bids.map(bid=>bid.reference).filter(Boolean);
      c.snags.splice(index,1);
      if(oldQuoteRefs.length){c.bids=[];delete c.award;delete c.awardedBid;delete c.quoteResubmissionRequested;}
      log(c,'Deleted confirmed snag '+snag.ref+(oldQuoteRefs.length?' before RFQ; prior quotations cleared ('+oldQuoteRefs.join(', ')+')':''));
    });
  });
  if(c.step===1)c.snags.forEach((snag,index)=>{
    const edit=$('editAssignedSnag'+index);
    if(edit)edit.onclick=()=>openAssignedSnagEditor(c,snag,index);
    bind('deleteAssignedSnag'+index,()=>{
      if(c.step!==1)throw Error('Snag items can only be deleted during Inspection Assigned.');
      if(!window.confirm('Delete '+snag.ref+' from this inspection?'))return;
      c.snags.splice(index,1);
      log(c,'Deleted snag item '+snag.ref+' during Inspection Assigned');
    });
  });
  bind('assign',v=>{Object.assign(c,v);move(c,1);});
  bind('rollback',v=>{
    const target=Number(v.targetStep),reason=String(v.reason||'').trim();
    if(!Number.isInteger(target)||target<0||target>=c.step||!reason)throw Error('Choose an earlier step and enter a reason.');
    const hasRahatiQuote=c.bids.some(bid=>bid.supplier==='Rahati Bayti');
    c.step=target;
    if(target<2)delete c.published;
    if(target<11)delete c.noWork;
    if(target<5){delete c.award;delete c.awardedBid;}
    if(target<=4&&hasRahatiQuote)c.quoteResubmissionRequested=true;
    else delete c.quoteResubmissionRequested;
    log(c,'Administrator returned case to '+steps[target]+' · '+reason);
  });
  bind('snag',async v=>{
    if(!Number.isFinite(Number(v.qty))||Number(v.qty)<=0)throw Error('Enter a measured quantity greater than zero.');
    let item;
    if(v.scopeType==='Non-BOQ item'){
      const description=String(v.customDescription||'').trim(),unit=String(v.customUnit||'').trim(),rate=readRate(v.customRate);
      if(!description)throw Error('Enter the non-BOQ work description.');
      if(!unit)throw Error('Enter the unit of measure for this non-BOQ item.');
      if(rate!==null&&(!Number.isFinite(rate)||rate<=0))throw Error('Enter a valid ABFM selling rate or leave it blank during snagging.');
      const number=c.snags.filter(s=>s.source==='Non-BOQ').length+1;
      item={ref:'NBOQ-'+String(number).padStart(3,'0'),source:'Non-BOQ',description,unit,
        rate,budget:null};
    }else{
      const line=catalog.find(x=>x.ref===v.scopeMatch);
      if(!line)throw Error('Select a matching BOQ scope from the search results.');
      const unit=line.unit||v.unit.trim();
      if(!unit)throw Error('Enter the unit of measure for this BOQ scope.');
      item={...line,source:line.source||'BOQ',unit};
    }
    const pending=inspectionDraft(c.id),file=selectedPhoto(v,'before');
    const before=file?.size?await readPhoto(file):pending?.before;
    if(!before)throw Error('Attach a before or after photo as requested.');
    const fields=Object.fromEntries(Object.entries(v).filter(([,value])=>typeof value==='string'));
    if(pending&&(JSON.stringify(fields)!==JSON.stringify(pending.fields)||before!==pending.before)){
      const live=await stateRequest('/api/state?view=cases&case='+encodeURIComponent(c.id));
      if(live.state.cases.find(record=>record.id===c.id)?.history?.some(h=>h.operationId===pending.operationId))
        throw Error('The previous attempt was saved. Refresh the case to review it before creating another inspection item.');
      if(live.revision!==revision)throw Error('Live records changed. Refresh the case and review your retained entry before retrying.');
    }
    const operationId=pending?.operationId||crypto.randomUUID();
    storeInspectionDraft(c.id,{fields,before,operationId});
    Object.assign(item,{notes:v.notes,qty:Number(v.qty),before});
    c.snags.push(item);
    log(c,'Engineer confirmed '+item.ref+(item.source==='Non-BOQ'?' · Non-BOQ item':''));
    c.history[0].operationId=operationId;
  });
  bind('confirm',()=>{c.published=true;move(c,2);});
  bind('no-work',()=>{c.published=true;c.noWork=true;log(c,'No reinstatement required');move(c,11);});
  bind('rfq',v=>{
    for(const snag of c.snags){
      if(isNonBoq(snag))continue;
      const line=catalog.find(item=>item.ref===snag.ref);
      if(!line)throw Error(snag.ref+' is not in the current BOQ. Reimport the latest BOQ or reselect this snag before RFQ.');
      snag.budget=line.budget;
      snag.rate=line.rate;
      if(!Number.isFinite(snag.budget)||!Number.isFinite(snag.rate))throw Error(snag.ref+' has no numeric Vendor Budget or ABFM BOQ Price in the current BOQ. Check the workbook row and reimport it.');
      if(line.serial)snag.serial=line.serial;
    }
    c.rfq=v;
    move(c,3);
  });
  bind('bid',v=>recordBid(c,v.supplier,v.reference,c.snags.map((_,i)=>readRate(v['rate'+i])),c.snags.map((s,i)=>isNonBoq(s)?readRate(v['customerRate'+i]):null)));
  if($('award')){
    const award=$('award');
    const currentBid=()=>c.bids[Number(award.elements.bid.value)];
    const review=$('receivedQuoteDetails');
    const viewQuote=$('viewReceivedQuote');
    const previewClient=$('receivedClientPreview');
    const updateReview=()=>{
      const bid=currentBid();
      review.innerHTML=receivedQuoteDetails(c,bid);
      viewQuote.hidden=bid?.supplier!=='Rahati Bayti';
      previewClient.hidden=viewQuote.hidden||!c.snags.every((snag,i)=>!isNonBoq(snag)||Number.isFinite(customerPrice(bid,i)));
    };
    award.elements.bid.addEventListener('change',updateReview);
    viewQuote.onclick=()=>showRecordedRahatiQuotation(c,currentBid());
    previewClient.onclick=()=>report(c,'Rahati Client Preview',currentBid());
    updateReview();
  }
  bind('award',v=>recommendAward(c,v));
  bind('cs',v=>{if(!v.approver.trim())throw Error('Enter the CS approver name.');log(c,'CS approved by '+v.approver.trim());move(c,6);});
  bind('rejectCs',v=>{const reason=v.reason.trim();if(!reason)throw Error('Enter a reason for resubmission.');c.award=null;delete c.awardedBid;c.quoteResubmissionRequested=true;log(c,'Operations rejected Rahati quotation and requested resubmission · '+reason);move(c,4);});
  bind('send',v=>{
    c.quotationDetails={client:quotationFields(c,false),tenant:quotationFields(c,true)};
    log(c,'Client submission '+v.submission);
    move(c,7);
  });
  bind('authorize',v=>{Object.assign(c,v);c.days=duration(total(c))??Number(v.days);log(c,'Client approval '+v.approval);move(c,8);});
  bind('start',v=>{if(v.started<c.ordered)throw Error('Start date precedes order confirmation.');c.started=v.started;move(c,9);});
  c.bids.filter(bid=>bid.supplier==='Rahati Bayti').forEach((bid,index)=>{
    const actual=$('actualRahatiQuote'+index);
    if(actual)actual.onclick=()=>showRecordedRahatiQuotation(c,bid);
  });
  if($('rahatiClientPreview'))$('rahatiClientPreview').onclick=()=>report(c,'Rahati Client Preview');
  if($('quoteSummary'))$('quoteSummary').onclick=()=>{
    const choice=$('award')?.elements.bid;
    const summary=quotationSummaryData(c,choice?c.bids[Number(choice.value)]:undefined);
    if(!summary){$('error').textContent='A supplier quotation and valid ABFM selling prices are required.';return;}
    downloadExcelFile(summary,quotationFields(c,false).reference+'-Quotation-Summary');
  };
  if($('previewWcr'))$('previewWcr').onclick=async ()=>{
    const formElement=$('wcr');
    if(!formElement.reportValidity())return;
    const button=$('previewWcr');
    const submit=formElement.querySelector('button:not([type])');
    button.disabled=submit.disabled=true;
    const previous=c.wcrDraft;
    try{
      const draft=await collectSupplierWcr(c,Object.fromEntries(new FormData(formElement)),false);
      c.wcrDraft={...draft,lines:draft.lines.map((line,i)=>({work:line.work,after:line.after===c.snags[i].after?'':line.after}))};
      await save();
      previewSupplierWcr(c,draft);
    }catch(error){
      c.wcrDraft=previous;
      $('error').textContent=error.message;
    }finally{button.disabled=submit.disabled=false;}
  };
  bind('wcr',async v=>{
    const report=await collectSupplierWcr(c,v,true);
    for(const [i,line] of c.snags.entries())if(line.result!=='Pass')line.after=report.lines[i].after;
    c.supplierWcr={reference:report.reference,remarks:report.remarks,signature:report.signature,lines:report.lines.map(line=>({work:line.work}))};
    delete c.reinspectionVerification;
    delete c.wcrDraft;
    c.wcr=report.reference;
    c.submitted=new Date().toLocaleDateString('en-GB',{timeZone:'Asia/Dubai'});
    log(c,'Supplier WCR '+report.reference);
    move(c,10);
  });
  bind('verify',async v=>{
    const engineer=String(v.inspector||'').trim(), name=String(v.engineerSign||'').trim();
    if(!engineer||!name||!v.inspectionDate)throw Error('Enter the Engineer name, signature and date of inspection.');
    const engineerImage=selectedPhoto(v,'engineerSignImage');const signature={name,image:engineerImage?.size?await readPhoto(engineerImage):''};
    if(Object.entries(v).some(([key,value])=>key.startsWith('result')&&value!=='Pass')&&!v.remarks.trim())throw Error('Enter rectification instructions for failed or partial work.');
    for(const [i,s] of c.snags.entries())if(s.result!=='Pass')s.result=v['result'+i];
    c.reinspectionVerification={engineer,date:v.inspectionDate,signature};
    log(c,'Reinspection on '+v.inspectionDate+' by '+engineer+' · '+v.remarks+' · '+c.snags.map(s=>s.ref+' '+s.result).join(', '));
    move(c,c.snags.every(s=>s.result==='Pass')?11:9);
  });
  for(const [id,type] of [['inspectionReport','Inspection report'],['snagReport','Snag report'],['rfqDocument','RFQ document'],['clientQuote','DP World quotation'],['tenantQuote','Tenant quotation'],['completion',c.step===11?'Final WCR':'Partial / draft WCR']]){
    if($(id))$(id).onclick=()=>report(c,type);
  }
}
if(globalThis.brand?.abfm)$('abfm').src=globalThis.brand.abfm;

const vendorAccountForm=$('vendorAccountForm');
if(vendorAccountForm)vendorAccountForm.onsubmit=async event=>{
  event.preventDefault();
  const status=$('vendorAccountStatus');
  const button=vendorAccountForm.querySelector('button');
  button.disabled=true;
  try{
    const result=await fetch('/api/rahati-account',{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({password:vendorAccountForm.elements.newPassword.value})});
    const body=await result.json();
    if(!result.ok)throw Error(body.error);
    vendorAccountForm.reset();
    status.textContent='Account ready. Username: '+body.username+'. Share the password securely with Rahati Bayti.';
  }catch(error){status.textContent=error.message;}
  finally{button.disabled=false;}
};
const operationsAccountForm=$('operationsAccountForm');
if(operationsAccountForm)operationsAccountForm.onsubmit=async event=>{
  event.preventDefault();
  const status=$('operationsAccountStatus');
  const button=operationsAccountForm.querySelector('button');
  button.disabled=true;
  try{
    const result=await fetch('/api/operations-account',{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({password:operationsAccountForm.elements.newPassword.value})});
    const body=await result.json();
    if(!result.ok)throw Error(body.error);
    operationsAccountForm.reset();
    status.textContent='Account ready. Username: '+body.username+'. Share the password securely with Operations.';
  }catch(error){status.textContent=error.message;}
  finally{button.disabled=false;}
};
function showAdminWorkspace(financial){
 const page=$('financialWorkspace'),casesPage=$('caseWorkspace');if(!page||!casesPage)return;
 page.hidden=!financial;casesPage.hidden=financial;document.body.classList.toggle('financial-active',financial);
 for(const [id,active] of [['financialSummary',financial],['caseWorkspaceTab',!financial]]){const tab=$(id);tab.classList.toggle('secondary',!active);if(active)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current');}
}
function financialStageChart(records){
 const groups=steps.slice(4).map((label,i)=>{const rows=records.filter(r=>r.step===i+4);return {label,actual:rows.reduce((s,r)=>s+r.actual,0),client:rows.reduce((s,r)=>s+r.client,0),count:rows.length};}).filter(r=>r.count);
 if(!groups.length)return '<section class="financial-chart"><h3>Quotation value by workflow stage</h3><p class="meta">No priced current quotations match the filters.</p></section>';
 const max=Math.max(1,...groups.flatMap(r=>[r.actual,r.client]));
 const bar=(value,type,label)=>'<div class="financial-chart-series"><div class="financial-bar-track"><div class="financial-bar '+type+'" style="width:'+Math.max(0,value/max*100).toFixed(4)+'%"></div></div><span aria-label="'+label+' '+e(money(value))+'">'+e(money(value))+'</span></div>';
 return '<section class="financial-chart" aria-label="Actual and client quotation value by workflow stage"><h3>Quotation value by workflow stage</h3><p class="meta">Current priced quotations only · AED excluding VAT</p><div class="financial-chart-legend"><span><i class="actual"></i>Actual Rahati</span><span><i class="client"></i>Client Rahati</span></div>'+groups.map(r=>'<div class="financial-chart-row"><div class="financial-chart-label">'+e(r.label)+' <small>'+r.count+' case(s)</small></div><div>'+bar(r.actual,'actual','Actual')+bar(r.client,'client','Client')+'</div></div>').join('')+'</section>';
}
async function openFinancialSummary(){
 if(operationsMode||!$('financialSummary')||!$('financialWorkspace'))return;
 if(formEdited&&!window.confirm('You have unsaved case edits. Open the financial report without saving them?'))return;
 const control=$('financialSummary'),page=$('financialWorkspace');control.disabled=true;showAdminWorkspace(true);page.innerHTML='<p role="status">Loading financial records…</p>';
 try{
  const response=await fetch('/api/financial-summary',{cache:'no-store'}),result=await response.json();
  if(!response.ok)throw Error(result.error||'Unable to load financial summary.');
  const records=result.rows,dialog=page;
  const headings=['Tenant name','Building name','Property / unit','Case ID','Quotation reference','Stage','Quotation status','Actual Rahati (AED)','Client Rahati (AED)','Profit (AED)','Margin %'];
  const display=(v)=>v==null?'—':money(v);
  const values=r=>[r.tenantName,r.building,r.site,r.caseId,r.reference+' · v'+r.version,steps[r.step]||'',r.approved?'Approved':'Submitted',r.actual,r.client,r.profit,r.margin];
  const logo=globalThis.brand?.abfm||'';
  dialog.innerHTML='<section class="financial-sheet"><div class="financial-heading"><img alt="Al Bonian FM" src="'+e(logo)+'"><div><h2>Quotation financial summary</h2><p>Confidential · Admin only · Quote Received onwards · AED excluding VAT</p></div></div><div class="financial-controls"><label>Search<input id="financialSearch" type="search" placeholder="Tenant, building, property, reference"></label><button class="financial-excel">Download Excel</button><button class="financial-pdf">Print / Save PDF</button><button class="financial-refresh secondary">Refresh report</button><p class="error" id="financialError" role="alert"></p></div><div id="financialReportBody"></div></section>';
  let visible=[],totals={};
  function renderFinancial(){
    const q=dialog.querySelector('#financialSearch').value.trim().toLowerCase();
    visible=records.filter(r=>values(r).join(' ').toLowerCase().includes(q));
    const current=visible.filter(r=>r.current),valid=current.filter(r=>r.profit!==null);
    totals={actual:valid.reduce((s,r)=>s+r.actual,0),client:valid.reduce((s,r)=>s+r.client,0),profit:valid.reduce((s,r)=>s+r.profit,0),valid:valid.length,missing:current.length-valid.length};
    totals.margin=totals.client?totals.profit/totals.client:null;
    const pct=v=>v==null?'—':(v*100).toFixed(2)+'%';
    dialog.querySelector('#financialReportBody').innerHTML='<p class="financial-note">Scope: Quote Received through Closed; drafts and earlier stages excluded. One quotation per case: selected award, otherwise latest submitted Rahati quotation. '+totals.valid+' priced cases; '+totals.missing+' incomplete cases excluded. '+visible.length+' quotations shown. Profit = client less actual; margin = profit / client. Incompatible scope is marked unavailable.</p>'+
      '<div class="financial-kpis">'+[['Actual Rahati',display(totals.actual)],['Client Rahati',display(totals.client)],['Profit',display(totals.profit)],['Margin',pct(totals.margin)]].map(([label,value])=>'<div><span>'+label+'</span><strong>'+value+'</strong></div>').join('')+'</div>'+
      financialStageChart(valid)+
      '<div class="wide"><table class="financial-table"><thead><tr>'+headings.map(h=>'<th>'+e(h)+'</th>').join('')+'</tr></thead><tbody>'+visible.map(r=>'<tr>'+values(r).map((v,i)=>'<td class="'+(i>=7?'financial-number':'')+(i>=9&&v<0?' error':'')+'">'+e(i===10?pct(v):i>=7?display(v):v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  }
  dialog.querySelector('#financialSearch').oninput=renderFinancial;
  dialog.querySelector('.financial-pdf').onclick=()=>printWithDocumentTitle('ABFM-Quotation-Financial-Summary');
  dialog.querySelector('.financial-excel').onclick=async()=>{
    try{
      const lines=[['','Al Bonian FM · Quotation financial summary'],['Confidential · Quote Received onwards · AED excluding VAT · Current priced cases: '+totals.valid+' · Incomplete excluded: '+totals.missing],['Current portfolio totals','','','','','','',totals.actual,totals.client,totals.profit,totals.margin??'—'],headings,...visible.map(r=>values(r).map(v=>v??'—'))];
      const data={template:'financial',sheetName:'Financial summary',lines:lines.map(r=>Array.from({length:11},(_,i)=>r[i]??'')),width:[28,24,22,18,26,22,20,19,19,19,13],classNames:new Set([4]),pictures:[],merged:['B1:K1','A2:K2','A3:G3'],styleCells:{},rowHeights:{1:42,2:26,3:26,4:32}};
      for(let n=1;n<=lines.length;n++)for(let i=0;i<11;i++)data.styleCells[String.fromCharCode(65+i)+n]=n===4?1:n===1?4:n===2?0:i===10&&(n===3||n>=5)?7:i>=7&&(n===3||n>=5)?3:n===3?5:0;
      const img=dialog.querySelector('.financial-heading img');await img.decode();
      const canvas=document.createElement('canvas'),scale=Math.min(110/img.naturalWidth,48/img.naturalHeight);canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
      data.pictures.push({row:0,column:0,source:canvas.toDataURL('image/png'),cx:canvas.width*9525,cy:canvas.height*9525,description:'Al Bonian FM'});
      downloadExcelFile(data,'ABFM-Quotation-Financial-Summary');
    }catch(error){dialog.querySelector('#financialError').textContent=error.message;}
  };
  dialog.querySelector('.financial-refresh').onclick=openFinancialSummary;renderFinancial();
 }catch(error){page.innerHTML='<p class="error" role="alert">'+e(error.message)+'</p><button id="retryFinancial" type="button">Retry</button>';$('retryFinancial').onclick=openFinancialSummary;}finally{control.disabled=false;}
}
if($('financialSummary')&&!operationsMode)$('financialSummary').onclick=openFinancialSummary;
if($('caseWorkspaceTab'))$('caseWorkspaceTab').onclick=()=>showAdminWorkspace(false);

// Admin-only metric: independent of case loading and saves.
function storageGB(bytes){
  const gb=bytes/1_000_000_000;
  return (gb>0&&gb<0.01?'<0.01':gb.toFixed(2))+' GB';
}
async function loadDatabaseStorage(){
  const card=$('databaseStorage'),button=$('databaseStorageRefresh'),status=$('databaseStorageStatus');
  if(!card||operationsMode||button.disabled)return;
  button.disabled=true;
  status.textContent='Checking storage…';
  try{
    const response=await fetch('/api/database-storage',{cache:'no-store',signal:AbortSignal.timeout(10000)});
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'Could not read database storage.');
    if(![result.usedBytes,result.estimatedAvailableBytes,result.totalBytes,result.percentUsed].every(v=>Number.isFinite(v)&&v>=0)||result.totalBytes<=0)throw Error('Invalid storage measurement.');
    $('databaseStorageUsed').textContent=storageGB(result.usedBytes);
    $('databaseStorageAvailable').textContent=storageGB(result.estimatedAvailableBytes);
    $('databaseStorageTotal').textContent=storageGB(result.totalBytes);
    $('databaseStorageProgress').value=Math.min(100,result.percentUsed);
    $('databaseStoragePercent').textContent=result.percentUsed.toFixed(1)+'% used';
    card.dataset.level=result.level;
    $('databaseStorageFigures').hidden=false;
    const checked=new Date(result.checkedAt).toLocaleString('en-GB',{timeZone:'Asia/Dubai',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
    const warning=result.level==='critical'?'High usage — check physical disk space and plan a storage upgrade now. ':result.level==='warning'?'Approaching capacity — review physical disk space. ':'';
    status.textContent=warning+'Updated '+checked+' (Dubai time).';
  }catch(error){
    // Do not present old numbers as current, or affect the case workspace.
    const previous=!$('databaseStorageFigures').hidden;
    status.textContent=previous?'Refresh failed — last displayed figures may be outdated. Retry or check Render.':'Storage status unavailable. Retry or check Render.';
    card.dataset.level='unavailable';
  }finally{button.disabled=false;}
}
if($('databaseStorage')&&!operationsMode){
  $('databaseStorageRefresh').onclick=loadDatabaseStorage;
  loadDatabaseStorage();
  setInterval(()=>{if(!document.hidden)loadDatabaseStorage();},5*60*1000);
}

const installApp=$('installApp');
if(installApp){
  let installPrompt;
  const hideInstall=()=>{installApp.hidden=true;installPrompt=null;};
  if(window.matchMedia('(display-mode: standalone)').matches||navigator.standalone)hideInstall();
  window.addEventListener('beforeinstallprompt',event=>{
    event.preventDefault();
    installPrompt=event;
  });
  window.addEventListener('appinstalled',hideInstall);
  installApp.onclick=async ()=>{
    if(installPrompt){
      const prompt=installPrompt;
      installPrompt=null;
      await prompt.prompt();
      if((await prompt.userChoice).outcome==='accepted')hideInstall();
      return;
    }
    const help=document.createElement('dialog');
    help.className='install-help';
    help.setAttribute('aria-labelledby','install-title');
    help.innerHTML='<h2 id="install-title">Install ABFM Snagging</h2>'+
      '<p><strong>iPhone or iPad:</strong> Open the site in Safari. Tap Share, then Add to Home Screen.</p>'+
      '<p><strong>Android, Windows or Mac:</strong> Open the site in Chrome or Edge and choose Install app or Add to Home Screen from the browser menu.</p>'+
      '<button type="button">Close</button>';
    document.body.append(help);
    help.querySelector('button').onclick=()=>help.close();
    help.addEventListener('close',()=>help.remove(),{once:true});
    help.showModal();
  };
}

async function loadNotificationSettings(){
  const box=$('notificationSettings'),status=$('notificationSettingsStatus');
  if(!box||!status)return;
  try{
    const response=await fetch('/api/notification-settings',{cache:'no-store'});
    if(response.status===403||response.status===404){box.hidden=true;return;}
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'Unable to load email recipients.');
    if($('operationsNotifyEmail'))$('operationsNotifyEmail').value=result.settings.operationsEmail||'';
    $('rahatiNotifyEmail').value=result.settings.rahatiEmail||'';
    $('engineerNotifyEmails').value=(result.settings.engineerEmails||[]).join('\n');
    status.textContent=result.smtpConfigured?'Recipients saved on the server. Email delivery is configured.':'Recipients saved. Add SMTP_PASS in Render to enable email delivery.';
  }catch(error){status.textContent=error.message;}
}
const notificationSettingsForm=$('notificationSettingsForm');
if(notificationSettingsForm){
  notificationSettingsForm.addEventListener('submit',async event=>{
    event.preventDefault();
    const button=notificationSettingsForm.querySelector('button[type="submit"]');
    button.disabled=true;
    const status=$('notificationSettingsStatus');
    try{
      const response=await fetch('/api/notification-settings',{method:'PUT',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({operationsEmail:$('operationsNotifyEmail')?.value.trim(),rahatiEmail:$('rahatiNotifyEmail').value.trim(),engineerEmails:$('engineerNotifyEmails').value.split(/[\n,;]+/).map(value=>value.trim()).filter(Boolean)})});
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Unable to save email recipients.');
      $('engineerNotifyEmails').value=(result.settings.engineerEmails||[]).join('\n');
      status.textContent=result.smtpConfigured?'Email recipients saved.':'Email recipients saved, but SMTP_PASS is missing from Render.';
    }catch(error){status.textContent=error.message;}
    finally{button.disabled=false;}
  });
}
if($('cases')){
  window.addEventListener('resize',()=>{
    if(revision===null||formEdited||writePending||document.querySelector('dialog[open]'))return;
    if(casePageSize()!==renderedCasePageSize){casePage=0;render();}
  },{passive:true});
  startOnline().catch(error=>{$('syncStatus').textContent=error.message;});
  loadNotificationSettings();
}
