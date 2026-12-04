'use strict';
const $=id=>document.getElementById(id);
const stages=['Received','Inspection Assigned','Snags Confirmed','RFQ Issued','Quote Received','CS Approval','Client Submission','Client Approval','Authorized','In Progress','Reinspection','Closed'];
let state=null,revision=null,selected=null,creatingRequest=false;
const money=value=>new Intl.NumberFormat('en-AE',{style:'currency',currency:'AED'}).format(value);
const isRahati=value=>{const name=String(value||'').toLowerCase().replace(/[^a-z]/g,'');return name==='rahati'||(name.includes('rahati')&&(name.includes('bayti')||name.includes('baiti')));};
function rahatiQuotations(record){const result=(record.bids||[]).filter(bid=>isRahati(bid.supplier));const selected=record.award&&isRahati(record.award)?record.bids?.[record.awardedBid]:null;if(selected&&!result.includes(selected))result.push(selected);return result;}
const node=(tag,text,className='')=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;if(className)item.className=className;return item;};
async function request(url){
  const response=await fetch(url,{cache:'no-store'});
  const body=await response.json().catch(()=>null);
  if(!response.ok)throw Error(body?.error||'The server did not confirm the request.');
  return body;
}
async function submitOperationAction(record,action,index,fields){
  const response=await fetch('/api/operations-action',{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action,caseId:record.id,index,revision,...(fields?{fields}:{})})});
  const body=await response.json().catch(()=>null);
  if(!response.ok)throw Error(body?.error||'The server did not confirm the snag update.');
  await load();
  $('syncStatus').textContent=body.stageConfirmed?'Inspection confirmed. Case moved to Snags Confirmed.':body.noWorkConfirmed?'Inspection published. No reinstatement work is required.':body.unchanged?'No snag changes to save.':'Snag item saved to the live database.';
}
async function readOperationPhoto(file){
  if(!file?.size)throw Error('Choose a before photo to replace the saved photo.');
  const supported=/^image\/(jpeg|png|webp)$/i.test(file.type)||(!file.type&&/\.(jpe?g|png|webp)$/i.test(file.name));
  if(!supported)throw Error('Choose a JPEG, PNG or WebP photo.');
  const readData=file=>new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('Unable to read the photo.'));reader.readAsDataURL(file);
  });
  if(file.size<=500000)return readData(file);
  if(file.size>25000000)throw Error('Choose a photo smaller than 25 MB.');
  const data=await readData(file),image=new Image();image.src=data;
  try{await image.decode();}catch{throw Error('This photo could not be opened. Choose another JPEG, PNG or WebP.');}
  const scale=Math.min(1,1440/Math.max(image.naturalWidth,image.naturalHeight));
  const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
  const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(image,0,0,canvas.width,canvas.height);
  for(const quality of [.78,.6,.4]){const encoded=canvas.toDataURL('image/jpeg',quality);if(encoded.length<=667000)return encoded;}
  throw Error('This photo could not be compressed. Choose a smaller image.');
}
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
function operationInspectionHtml(record,rfq=false){
  const logo=globalThis.brand?.abfm||'';
  const details=record.inspectionDetails||{};
  const sourceItems=Array.isArray(record.snags)&&record.snags.length?record.snags:[{location:record.site,notes:'No reinstatement work is required.'}];
  const pages=[];for(let i=0;i<sourceItems.length;i+=2)pages.push(sourceItems.slice(i,i+2));
  const caseReference=[record.id,record.tenantName,record.building].filter(Boolean).join(' · ');
  const reportDate=details.date||record.date||'';
  const date=reportDate?String(reportDate).split('-').reverse().join('/'):'';
  return pages.map((page,pageIndex)=>{
    const rows=page.map((line,index)=>{
      const itemIndex=pageIndex*2+index;
      const location=details['location'+itemIndex]||line.location||details.location||record.site||'';
      const notes=details['notes'+itemIndex]??line.notes??'';
      const evidence=line.before?'<img class="inspection-photo" src="'+escapeHtml(line.before)+'" alt="Inspection photograph">':'';
      return '<tr><td>'+(itemIndex+1)+'</td><td>'+evidence+'</td><td><strong>'+escapeHtml(location)+'</strong><div class="inspection-comment">'+[line.ref,line.description,notes].filter(Boolean).map(escapeHtml).join('<br>')+'</div></td><td>'+escapeHtml(line.qty??'')+'</td><td>'+escapeHtml(line.unit||'')+'</td></tr>';
    }).join('');
    const rfqNotes=rfq?'<div class="inspection-rfq-notes">'+(record.rfq?.deadline?'<p><strong>Quotation deadline:</strong> '+escapeHtml(record.rfq.deadline)+'</p>':'')+(record.rfq?.instructions?'<p><strong>Site instructions:</strong> '+escapeHtml(record.rfq.instructions)+'</p>':'')+(sourceItems.some(line=>line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-'))?'<p><strong>Non-BOQ custom scope:</strong> These items are outside the approved BOQ. Rahati must provide actual cost and proposed customer price for each.</p>':'')+'</div>':'';
    const acknowledgement='<section class="inspection-signatures"><h3>1. LESSEE ACKNOWLEDGEMENT &amp; SIGNATURES</h3><p>I, ________________________, acknowledge receipt and inspection of the facility.</p><p>Lessee Name &amp; Signature: ________________________________________</p><p>Date: ____________________</p><div class="inspection-signature-grid"><div><strong>Al Bonian FM</strong><p>'+escapeHtml(details.engineer||record.engineer||'')+'</p><span>Signature: ____________________</span><span>Date: ______________</span></div><div><strong>Authorized Signatory</strong><span>Signature: ____________________</span><span>Date: ______________</span></div></div></section>';
    return '<section class="inspection-sheet"><div class="inspection-heading"><img src="'+escapeHtml(logo)+'" alt="Al Bonian FM"><h2 id="inspection-title-'+pageIndex+'">'+(rfq?'Request for Quotation (RFQ)':'End of Lease Inspection Report')+'</h2></div><div class="inspection-meta"><div><strong>Building Name:</strong> '+escapeHtml(details.building||record.building||record.site||'')+'</div><div><strong>Case Reference:</strong> '+escapeHtml(caseReference)+'</div><div><strong>Tenant Name:</strong> '+escapeHtml(details.tenant||record.tenantName||'–')+'</div><div><strong>Location:</strong> '+escapeHtml(details.location||record.site||'')+'</div><div><strong>Survey Date:</strong> '+escapeHtml(date)+'</div><div><strong>Task ID:</strong> '+escapeHtml(details.task||record.inspection||record.id)+'</div><div><strong>Inspector:</strong> '+escapeHtml(details.engineer||record.engineer||'')+'</div><div class="inspection-count">Composed of '+pages.length+(pages.length===1?' Page':' Pages')+'</div></div><table class="inspection-table '+(rfq?'rfq-table':'')+'"><colgroup><col><col><col><col><col></colgroup><thead><tr><th scope="col">No</th><th scope="col">Area / Photograph</th><th scope="col">Location / Comment / Concern</th><th scope="col">Qty</th><th scope="col">Unit</th></tr></thead><tbody>'+rows+'</tbody></table>'+(pageIndex===pages.length-1?(rfq?rfqNotes:'')+acknowledgement:'')+'</section>';
  }).join('');
}
function openOperationInspectionReport(record,rfq=false){
  const dialog=document.createElement('dialog');dialog.className='inspection-dialog';dialog.setAttribute('aria-labelledby','inspection-title-0');
  dialog.innerHTML='<div class="inspection-document">'+operationInspectionHtml(record,rfq)+'</div><button type="button" class="print">Print / Save PDF</button> <button type="button" class="dismiss secondary">Close</button>';
  document.body.append(dialog);dialog.querySelector('.print').onclick=()=>window.print();dialog.querySelector('.dismiss').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
}
function labelCaseTable(table){
  table.setAttribute('role','table');
  const headings=Array.from(table.tHead.rows[0].cells);
  table.tHead.setAttribute('role','rowgroup');
  table.tHead.rows[0].setAttribute('role','row');
  headings.forEach(heading=>{
    heading.scope='col';
    heading.setAttribute('role','columnheader');
  });
  for(const body of table.tBodies){
    body.setAttribute('role','rowgroup');
    for(const row of body.rows){
      row.setAttribute('role','row');
      Array.from(row.cells).forEach((cell,index)=>{
        cell.setAttribute('role','cell');
        const label=node('span',headings[index].textContent,'case-field-label');
        label.setAttribute('aria-hidden','true');
        cell.prepend(label);
      });
    }
  }
}

function renderConfirmedSnagTable(article,record){
  if(record.step!==2)return;
  const lines=Array.isArray(record.snags)?record.snags:[];
  if(lines.length){
    const section=node('section');section.className='confirmed-snag-summary';
    const wrap=node('div',undefined,'wide case-data');
    const table=document.createElement('table'),head=document.createElement('thead'),headRow=document.createElement('tr');
    ['Line type','Reference','Scope','Qty','Evidence','Verification','Actions'].forEach(label=>headRow.append(node('th',label)));
    head.append(headRow);table.append(head);
    const body=document.createElement('tbody');
    lines.forEach((line,index)=>{
      const row=document.createElement('tr');
      const nonBoq=line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-');
      const typeCell=document.createElement('td');
      if(nonBoq){const badge=node('strong','NON-BOQ CUSTOM SCOPE');badge.className='nonboq-badge';typeCell.append(badge);}else typeCell.textContent='BOQ';
      row.append(typeCell,node('td',line.ref||''));
      const scope=node('td');scope.append(node('span',line.description||''));
      if(line.notes)scope.append(document.createElement('br'),node('span',line.notes));
      if(nonBoq&&!Number.isFinite(line.rate))scope.append(document.createElement('br'),node('span','ABFM selling price can be entered before quotation approval.','meta'));
      else if(!nonBoq&&(!Number.isFinite(line.rate)||!Number.isFinite(line.budget)))scope.append(document.createElement('br'),node('strong','BOQ pricing needs review before RFQ','error'));
      row.append(scope,node('td',String(line.qty??'')+' '+String(line.unit||'')));
      const evidence=node('td');
      if(line.before){const figure=document.createElement('figure'),img=document.createElement('img');img.src=line.before;img.alt='Before';figure.append(img,node('figcaption','Before'));evidence.append(figure);}
      row.append(evidence,node('td',line.result||'Pending'));
      const actionCell=node('td'),details=document.createElement('details'),summary=node('summary','Edit');details.append(summary);
      const form=document.createElement('form');form.className='confirmed-snag-item';
      form.append(node('h4',(line.ref||'Snag '+(index+1))+' · '+(nonBoq?'Non-BOQ':'BOQ')));
      const add=(name,label,value,type='text')=>{
        const wrapper=node('label');wrapper.append(document.createTextNode(label));
        let input;if(name==='notes'){input=document.createElement('textarea');input.value=value||'';input.maxLength=5000;}
        else{input=document.createElement('input');input.type=type;input.value=value??'';input.maxLength=name==='qty'?20:5000;if(name==='qty'){input.min='.01';input.step='.01';input.required=true;}}
        input.name=name;if(name==='description'||name==='unit')input.required=true;wrapper.append(input);form.append(wrapper);
      };
      add('description','Scope / work description',line.description);
      add('qty','Qty',line.qty,'number');
      add('unit','Unit',line.unit);
      add('notes','Observation / recommended work',line.notes);
      if(line.before)form.append(node('p','A before photo is saved. Select a file only to replace it.','meta'));
      const photoOptions=node('div');photoOptions.className='photo-input-options';
      for(const [name,label,capture] of [['before','Replace before photo · Upload from device',false],['beforeCamera','Replace before photo · Take photo',true]]){
        const wrapper=node('label');wrapper.append(document.createTextNode(label));const input=document.createElement('input');input.type='file';input.name=name;input.accept='image/jpeg,image/png,image/webp';if(capture)input.setAttribute('capture','environment');wrapper.append(input);photoOptions.append(wrapper);
      }
      form.append(photoOptions);
      const controls=node('div');controls.className='snag-edit-actions';
      const save=node('button','Save changes');save.type='submit';const remove=node('button','Delete snag point','secondary');remove.type='button';
      controls.append(save,remove);form.append(controls);details.append(form);actionCell.append(details);row.append(actionCell);body.append(row);
      form.addEventListener('submit',async event=>{
        event.preventDefault();save.disabled=true;
        try{const values=Object.fromEntries(new FormData(form));const file=values.beforeCamera?.size?values.beforeCamera:values.before;delete values.beforeCamera;delete values.before;if(file?.size)values.before=await readOperationPhoto(file);values.qty=Number(values.qty);await submitOperationAction(record,'edit-snag',index,values);}
        catch(error){$('syncStatus').textContent=error.message;save.disabled=false;}
      });
      remove.addEventListener('click',async()=>{if(!window.confirm('Delete '+(line.ref||'this snag point')+' from the confirmed snag list?'))return;remove.disabled=true;try{await submitOperationAction(record,'delete-snag',index);}catch(error){$('syncStatus').textContent=error.message;remove.disabled=false;}});
    });
    table.append(body);labelCaseTable(table);wrap.append(table);section.append(wrap);article.append(section);
  }
  const actions=node('div');actions.className='case-report-actions';
  if(record.published||lines.length){const inspection=node('button','Inspection report');inspection.type='button';inspection.onclick=()=>openOperationInspectionReport(record,false);actions.append(inspection);}
  if(record.published&&lines.length){const rfq=node('button','RFQ Document · Print / Save PDF');rfq.type='button';rfq.onclick=()=>openOperationInspectionReport(record,true);actions.append(rfq);}
  if(actions.childNodes.length)article.append(actions);
}
function renderConfirmedSnags(article,record){
  if(record.step!==2)return;
  const section=node('section');section.className='confirmed-snag-editor';
  const items=Array.isArray(record.snags)?record.snags:[];
  if(!items.length){
    section.append(node('p','No snag points remain. Record that no reinstatement is required to close this case.'));
    const noWork=node('button','Confirm no reinstatement required');noWork.type='button';
    noWork.addEventListener('click',async()=>{noWork.disabled=true;try{await submitOperationAction(record,'confirm-no-work');}catch(error){$('syncStatus').textContent=error.message;noWork.disabled=false;}});
    section.append(noWork);
  }else{
    section.append(node('h3','Confirmed snag points'));
    section.append(node('p','Review each row. Open Edit on a snag to apply client feedback before issuing the RFQ.','meta'));
  }
  article.append(section);
}
function renderInspectionSnags(article,record){
  if(record.step!==0&&record.step!==1)return;
  const assigned=record.step===1;
  const section=node('section');section.className='ops-inspection-snags';
  section.append(node('h2','Inspection'));
  if(!assigned)section.append(node('p','Waiting for Admin to assign the inspection.','meta'));
  const items=Array.isArray(record.snags)?record.snags:[];
  if(assigned){
    const advance=node('button',items.length?'Confirm inspection · advance to Snags Confirmed':'Confirm no reinstatement required');
    advance.type='button';advance.style.margin='12px 0 16px';
    advance.addEventListener('click',async()=>{
      advance.disabled=true;
      try{await submitOperationAction(record,items.length?'confirm-inspection':'confirm-no-work');}
      catch(error){$('syncStatus').textContent=error.message;advance.disabled=false;}
    });
    section.append(advance);
  }
  section.append(node('h3','Snag items'));
  if(!items.length)section.append(node('p','No snag items recorded.','meta'));
  items.forEach((line,index)=>{
    const card=node('div');card.className='ops-snag-row';
    const content=node('div');content.className='ops-snag-content';
    content.append(node('strong',['Snag '+(index+1),line.ref,line.source==='Non-BOQ'?'Non-BOQ':'BOQ'].filter(Boolean).join(' · ')));
    const scope=node('p');scope.className='ops-snag-scope';scope.textContent=line.description||'';
    content.append(scope);
    const meta=node('p','Qty: '+String(line.qty??'')+' '+String(line.unit||''),'meta');content.append(meta);
    if(line.notes)content.append(node('p','Observation: '+line.notes,'meta'));
    if(line.before){
      const photo=document.createElement('img');photo.src=line.before;photo.alt='Before photo';photo.className='ops-snag-photo';content.append(photo);
    }
    if(!assigned){
      card.append(content);
      section.append(card);
      return;
    }
    const actions=node('div');actions.className='operation-form-actions';
    const edit=node('button','Edit','secondary');edit.type='button';
    const remove=node('button','Delete');remove.type='button';
    actions.append(edit,remove);card.append(content,actions);
    const form=document.createElement('form');form.className='ops-snag-edit-form';form.hidden=true;
    const add=(name,label,value,type='text')=>{
      const wrapper=node('label');wrapper.append(document.createTextNode(label));
      let control;
      if(name==='description'||name==='notes'){control=document.createElement('textarea');control.value=value||'';control.maxLength=name==='description'?5000:5000;}
      else{control=document.createElement('input');control.type=type;control.value=value??'';control.maxLength=100;if(name==='qty'){control.min='0.01';control.max='100000000';control.step='0.01';control.required=true;}}
      control.name=name;if(name==='description'||name==='unit')control.required=true;
      wrapper.append(control);form.append(wrapper);
    };
    add('description','Scope of work',line.description);
    add('qty','Qty',line.qty,'number');
    add('unit','Unit',line.unit);
    add('notes','Observation / recommended work',line.notes);
    const formActions=node('div');formActions.className='ops-snag-actions';
    const save=node('button','Save changes');save.type='submit';
    const cancel=node('button','Cancel','secondary');cancel.type='button';
    formActions.append(save,cancel);form.append(formActions);card.append(form);
    edit.addEventListener('click',()=>{form.hidden=!form.hidden;});
    cancel.addEventListener('click',()=>{form.hidden=true;});
    remove.addEventListener('click',async()=>{
      if(!window.confirm('Delete '+(line.ref||'this snag item')+' from the inspection?'))return;
      remove.disabled=true;
      try{await submitOperationAction(record,'delete-snag',index); }
      catch(error){$('syncStatus').textContent=error.message;remove.disabled=false;}
    });
    form.addEventListener('submit',async event=>{
      event.preventDefault();save.disabled=true;
      try{
        const data=Object.fromEntries(new FormData(form));
        data.qty=Number(data.qty);
        await submitOperationAction(record,'edit-snag',index,data);
      }catch(error){$('syncStatus').textContent=error.message;save.disabled=false;}
    });
    section.append(card);
  });
  article.append(section);
}
function renderRfqIssue(article,record){
  if(record.step!==2||!Array.isArray(record.snags)||!record.snags.length)return;
  const section=node('section');section.className='ops-rfq-issue';
  section.append(node('h2','Issue RFQ to Rahati Bayti'));
  section.append(node('p','Send the confirmed snag scope and available photos to Rahati Bayti for quotation.','meta'));
  const form=document.createElement('form');
  const deadlineLabel=node('label');deadlineLabel.append(document.createTextNode('Quotation deadline'));
  const deadline=document.createElement('input');deadline.type='date';deadline.name='deadline';deadlineLabel.append(deadline);form.append(deadlineLabel);
  const instructionsLabel=node('label');instructionsLabel.append(document.createTextNode('Site instructions for Rahati Bayti'));
  const instructions=document.createElement('textarea');instructions.name='instructions';instructions.maxLength=2000;instructions.rows=3;
  instructionsLabel.append(instructions);form.append(instructionsLabel);
  const send=node('button','Share snagging and issue RFQ to Rahati Bayti');send.type='submit';form.append(send);
  form.addEventListener('submit',async event=>{
    event.preventDefault();send.disabled=true;
    try{
      const fields=Object.fromEntries(new FormData(form));
      const response=await fetch('/api/operations-action',{method:'PUT',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'issue-rfq',caseId:record.id,revision,fields})});
      const body=await response.json().catch(()=>null);
      if(!response.ok)throw Error(body?.error||'The server did not confirm RFQ issuance.');
      await load();
      const email=body.notifications?.find(item=>item.event==='rfq-issued');
      $('syncStatus').textContent=email?.status==='sent'
        ?'RFQ issued to Rahati Bayti and notification sent.'
        :email?.status==='missing-recipient'
          ?'RFQ issued, but the Rahati notification address is not configured.'
          :'RFQ issued to Rahati Bayti. The case is now at RFQ Issued.';
    }catch(error){$('syncStatus').textContent=error.message;send.disabled=false;}
  });
  section.append(form);article.append(section);
}
function isLockedCase(record){
  return record.locked||record.step===3||record.step===9;
}
const caseList=$('cases');
const caseSearch=$('caseSearch');
const stageFilter=$('stageFilter');
const casePagination=document.querySelector('.case-pagination');
const previousCasePage=casePagination.querySelector('[data-page-step="-1"]');
const nextCasePage=casePagination.querySelector('[data-page-step="1"]');
const casePageSummary=casePagination.querySelector('.case-page-summary');
let casePage=0,renderedPageSize=0;

stages.forEach((label,index)=>{
  const option=document.createElement('option');
  option.value=String(index);
  option.textContent=index===3||index===9?label+' · locked':label;
  stageFilter.append(option);
});

function matchingCases(){
  const words=caseSearch.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return state.cases.filter(record=>{
    if(stageFilter.value!==''&&String(record.step)!==stageFilter.value)return false;
    if(!words.length)return true;
    const searchText=[record.id,record.tenantName,record.building,record.site,record.client,
      record.quotationReference,record.inspection,record.reinstatement,stages[record.step],
      ...(record.snags||[]).flatMap(item=>[item.ref,item.description]),
      ...(record.bids||[]).map(quote=>quote.reference)].filter(Boolean).join(' ').toLocaleLowerCase();
    return words.every(word=>searchText.includes(word));
  });
}

function casePageSize(){
  const columns=Number.parseInt(getComputedStyle(caseList).getPropertyValue('--case-columns'),10)||5;
  return columns*2;
}

function renderCaseList(visible=matchingCases()){
  renderedPageSize=casePageSize();
  const pageCount=Math.max(1,Math.ceil(visible.length/renderedPageSize));
  casePage=Math.max(0,Math.min(casePage,pageCount-1));
  const start=casePage*renderedPageSize;
  const cards=visible.slice(start,start+renderedPageSize).map(record=>{
    const button=document.createElement('button');
    button.type='button';
    button.className='secondary case-card';
    button.dataset.caseId=record.id;
    if(record.id===selected)button.setAttribute('aria-current','true');
    const locked=isLockedCase(record);
    button.disabled=locked;
    const status=locked?'Locked · Under Rahati Bayti':rahatiQuotations(record).length?'Rahati quote received':'';
    button.textContent=[record.id,record.tenantName,record.building,record.site,stages[record.step],status]
      .filter(Boolean).filter((value,index,values)=>values.indexOf(value)===index).join(' · ');
    return button;
  });
  if(!cards.length){
    const empty=document.createElement('p');
    empty.className='meta case-empty';
    empty.textContent=caseSearch.value.trim()||stageFilter.value?'No cases match these search filters.':'No cases available.';
    cards.push(empty);
  }
  caseList.replaceChildren(...cards);
  casePagination.hidden=!visible.length;
  casePageSummary.textContent=visible.length
    ?'Showing '+(start+1)+'–'+Math.min(start+renderedPageSize,visible.length)+' of '+visible.length+' cases · Page '+(casePage+1)+' of '+pageCount
    :'';
  previousCasePage.disabled=casePage===0;
  nextCasePage.disabled=casePage===pageCount-1;
}

function resetCaseSearchPage(){
  casePage=0;
  render();
}
caseSearch.addEventListener('input',resetCaseSearchPage);
stageFilter.addEventListener('change',resetCaseSearchPage);
caseList.addEventListener('click',event=>{
  const button=event.target.closest('button[data-case-id]');
  if(!button||button.disabled)return;
  creatingRequest=false;
  selected=button.dataset.caseId;
  render();
});
casePagination.addEventListener('click',event=>{
  const button=event.target.closest('button[data-page-step]');
  if(!button||button.disabled)return;
  casePage+=Number(button.dataset.pageStep);
  renderCaseList();
});
window.addEventListener('resize',()=>{
  if(!renderedPageSize||renderedPageSize===casePageSize())return;
  const previousStart=casePage*renderedPageSize;
  casePage=Math.floor(previousStart/casePageSize());
  renderCaseList();
},{passive:true});

function render(){
  if(!state)return;
  const visible=matchingCases();
  if(selected&&!visible.some(record=>record.id===selected&&!isLockedCase(record)))selected=null;
  renderCaseList(visible);
  const record=visible.find(item=>item.id===selected);
  const detail=$('detail');
  detail.replaceChildren();
  if(creatingRequest){
    const article=node('article');
    article.append(node('h1','New snagging request'));
    article.append(node('p','Register a client request. It will be added to the shared case register with a new case ID.','meta'));
    const form=document.createElement('form');form.id='operationRequestForm';
    const addInput=(name,label,maxLength,required=false)=>{
      const wrapper=node('label');wrapper.append(document.createTextNode(label));
      const control=document.createElement('input');control.name=name;control.maxLength=maxLength;control.required=required;
      wrapper.append(control);form.append(wrapper);
    };
    addInput('client','Client name',200,true);
    addInput('site','Property / unit',300,true);
    addInput('tenantName','Tenant name',200);
    addInput('building','Building name',200);
    addInput('contact','Requester / contact',200,true);
    const requestLabel=node('label');requestLabel.append(document.createTextNode('Request details'));
    const requestField=document.createElement('textarea');requestField.name='request';requestField.maxLength=5000;requestField.required=true;
    requestLabel.append(requestField);form.append(requestLabel);
    addInput('inspection','Inspection CAFM task ID',100);
    addInput('reinstatement','Reinstatement CAFM task ID',100);
    const actions=node('div');actions.className='operation-form-actions';
    const submit=node('button','Create request');submit.type='submit';
    const cancel=node('button','Cancel','secondary');cancel.type='button';
    actions.append(submit,cancel);form.append(actions);
    const error=node('p');error.className='error';error.setAttribute('role','alert');error.hidden=true;
    article.append(form,error);detail.append(article);
    cancel.addEventListener('click',()=>{creatingRequest=false;render();});
    form.addEventListener('submit',async event=>{
      event.preventDefault();submit.disabled=true;error.hidden=true;
      try{
        if(revision===null)throw Error('Wait until the live case register finishes loading, then try again.');
        const fields=Object.fromEntries(new FormData(form));
        const response=await fetch('/api/operations-action',{method:'PUT',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({action:'register-case',revision,fields})});
        const body=await response.json().catch(()=>null);
        if(!response.ok)throw Error(body?.error||'Could not save the request.');
        creatingRequest=false;selected=body.caseId;
        await load();
        $('syncStatus').textContent='Snagging request saved to the live database.';
      }catch(err){error.textContent=err.message;error.hidden=false;submit.disabled=false;}
    });
    return;
  }
  if(!record){
    detail.append(node('article','Select a case to view its Rahati quotation.'));
    return;
  }
  const article=node('article');
  article.append(node('h1',record.site||'Snagging case'));
  const earlyInspection=record.step===0||record.step===1;
  const summary=[record.id,record.tenantName,record.building,record.client,record.contact].filter(value=>value&&value!==record.site);
  article.append(node('p',[...new Set(summary)].join(' · '),'meta'));
  if(earlyInspection||record.step===2){
    if(record.quotationReference)article.append(node('p','Quotation reference '+record.quotationReference,'meta'));
    if(record.request)article.append(node('p',record.request));
    const cafmTasks=[...new Set([record.inspection,record.reinstatement].filter(Boolean))];
    if(cafmTasks.length)article.append(node('p','CAFM '+cafmTasks.join(' / '),'meta'));
  }
  const adminReturn=String(record.history?.[0]?.event||'').match(/^Administrator returned case to (.+?) · /);
  if(adminReturn)article.append(node('p','Admin returned this case to '+adminReturn[1]+'. Continue the normal work for this stage using the controls below.','status'));
  article.append(node('h2','Workflow stages'));
  const workflow=node('ol');
  workflow.className='steps';
  stages.forEach((label,index)=>{
    const item=node('li',label);
    if(index===record.step)item.setAttribute('aria-current','step');
    workflow.append(item);
  });
  article.append(workflow);
  renderConfirmedSnags(article,record);
  renderRfqIssue(article,record);
  renderConfirmedSnagTable(article,record);
  const editSection=node('section');
  editSection.append(node('h2','Case information'));
  editSection.append(node('p','Update the client, property, tenant and task details. Quotation rates and vendor submissions remain read-only.'));
  const editForm=document.createElement('form');
  editForm.id='caseInformationForm';
  const addField=(name,label,value,multiline=false,maxLength=500)=>{
    const wrapper=node('label');
    wrapper.append(document.createTextNode(label));
    const control=document.createElement(multiline?'textarea':'input');
    if(!multiline)control.type='text';
    control.name=name;control.maxLength=maxLength;control.value=value||'';
    if(name==='client'||name==='site')control.required=true;
    wrapper.append(control);editForm.append(wrapper);
  };
  addField('client','Client name',record.client, false, 200);
  addField('site','Property / unit',record.site, false, 300);
  addField('tenantName','Tenant name',record.tenantName, false, 200);
  addField('building','Building name',record.building, false, 200);
  addField('contact','Requester / contact',record.contact, false, 200);
  addField('request','Request details',record.request, true, 5000);
  addField('inspection','Inspection CAFM task ID',record.inspection, false, 100);
  addField('reinstatement','Reinstatement CAFM task ID',record.reinstatement, false, 100);
  const saveDetails=node('button','Save case information');
  saveDetails.type='submit';
  editForm.append(saveDetails);
  editForm.addEventListener('submit',async event=>{
    event.preventDefault();
    saveDetails.disabled=true;
    try{
      const fields=Object.fromEntries(new FormData(editForm));
      const response=await fetch('/api/operations-action',{method:'PUT',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'update-case-information',caseId:record.id,revision,fields})});
      const body=await response.json().catch(()=>null);
      if(!response.ok)throw Error(body?.error||'The server did not confirm the update.');
      await load();
      $('syncStatus').textContent=body.unchanged?'No case information changes to save.':'Case information saved to the live database.';
    }catch(error){
      $('syncStatus').textContent=error.message;
      saveDetails.disabled=false;
    }
  });
  editSection.append(editForm);
  const editDetails=document.createElement('details');
  editDetails.append(node('summary','Edit case information'),editSection);
  article.insertBefore(editDetails,article.children[1]||null);
  renderInspectionSnags(article,record);
  const quotations=rahatiQuotations(record);
  if(!quotations.length){
    if(!earlyInspection)article.append(node('p','The Rahati quotation will appear here after it is received.'));
    detail.append(article);
    return;
  }
  const previousQuoteDetails=document.createElement('details');
  if(quotations.length>1){previousQuoteDetails.append(node('summary','Previous Rahati submissions ('+(quotations.length-1)+')'));}
  const previousQuoteList=node('div');
  for(const [quoteIndex,bid] of quotations.entries()){
    const latest=quoteIndex===quotations.length-1;
    const section=node(earlyInspection?'details':'section');
    section.append(node(earlyInspection?'summary':'h2',(latest?'Latest Rahati Bayti quotation':'Previous Rahati Bayti quotation')+' · '+(bid.reference||'Quotation')));
    section.append(node('p','Submitted total: '+money(bid.total||0)+' (AED)','meta'));
    const table=node('table');
    const head=node('thead'),headRow=node('tr');
    ['Snag No.',...(earlyInspection?[]:['BOQ Ref.','Work scope','Qty']),'Actual rate (AED)','Actual total (AED)','Client price (AED)','Client total (AED)'].forEach(label=>headRow.append(node('th',label)));
    head.append(headRow);table.append(head);
    const body=node('tbody');
    (record.snags||[]).forEach((line,index)=>{
      const rate=bid.rates?.[index]??0,clientRate=bid.customerRates?.[index]??null,qty=Number(line.qty||0);
      const row=node('tr');
      row.append(node('td',String(index+1)));
      if(!earlyInspection){
        row.append(node('td',line.ref||''));
        row.append(node('td',line.description||''));
        row.append(node('td',String(line.qty??'')+' '+(line.unit||'')));
      }
      const rateCell=node('td',money(rate));
      const latestRevision=latest;
      if(latestRevision){rateCell.style.color='#13733f';rateCell.style.fontWeight='700';rateCell.title='Latest Rahati submission';}
      row.append(rateCell);
      row.append(node('td',money(Math.round(qty*Number(rate)*100)/100)));
      row.append(node('td',Number.isFinite(clientRate)?money(clientRate):'–'));
      row.append(node('td',Number.isFinite(clientRate)?money(Math.round(qty*clientRate*100)/100):'–'));
      body.append(row);
    });
    table.append(body);
    labelCaseTable(table);
    const tableWrap=node('div',undefined,'wide case-data');
    tableWrap.append(table);
    section.append(tableWrap);
    if(bid.manualAttachment?.data){
      const download=node('button','Download manual Rahati quotation','secondary');
      download.type='button';
      download.addEventListener('click',()=>{
        const link=document.createElement('a');
        link.href=bid.manualAttachment.data;
        link.download=String(bid.manualAttachment.name||'Rahati-quotation').replace(/[\\/]/g,'');
        document.body.append(link);link.click();link.remove();
      });
      section.append(download);
    }
    if(latest)article.append(section);else previousQuoteList.append(section);
  }
  if(quotations.length>1){previousQuoteDetails.append(previousQuoteList);article.append(previousQuoteDetails);}
  if(record.step===5){
    const form=node('form');
    const label=node('label','CS approver');
    const approver=node('input');approver.name='approver';approver.required=true;approver.maxLength=200;
    label.append(approver);
    const approve=node('button','Record CS approval');approve.type='submit';
    const message=node('p');message.setAttribute('role','alert');
    form.append(label,approve,message);
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(!approver.value.trim()){message.textContent='Enter the CS approver name.';return;}
      approve.disabled=true;
      try{
        const response=await fetch('/api/operations-action',{method:'PUT',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({action:'record-cs-approval',caseId:record.id,fields:{approver:approver.value.trim()},revision})});
        const body=await response.json().catch(()=>null);
        if(!response.ok)throw Error(body?.error||'The server did not confirm CS approval.');
        await load();
        $('syncStatus').textContent='CS approval recorded. Case moved to Client Submission.';
      }catch(error){message.textContent=error.message;$('syncStatus').textContent=error.message;approve.disabled=false;}
    });
    article.append(form);
  }
  if(record.step===5&&quotations.length){
    const reject=node('button','Reject quotation · request Rahati resubmission','secondary');
    reject.type='button';
    reject.addEventListener('click',async()=>{
      const reason=window.prompt('Enter the reason for requesting a revised Rahati quotation:');
      if(!reason||!reason.trim())return;
      reject.disabled=true;
      try{
        const response=await fetch('/api/operations-action',{method:'PUT',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({action:'reject-quotation',caseId:record.id,reason:reason.trim(),revision})});
        const body=await response.json().catch(()=>null);
        if(!response.ok)throw Error(body?.error||'The server did not confirm the request.');
        await load();
        $('syncStatus').textContent='Quotation returned to Rahati for resubmission.';
      }catch(error){
        $('syncStatus').textContent=error.message;
        reject.disabled=false;
      }
    });
    article.append(reject);
  }
  detail.append(article);
}
$('newRequest').addEventListener('click',()=>{
  creatingRequest=true;
  selected=null;
  caseSearch.value='';
  stageFilter.value='';
  casePage=0;
  render();
});
async function load(manual=false){
  const status=$('syncStatus');
  $('refresh').disabled=true;
  try{
    const result=await request('/api/state');
    state=result.state;revision=result.revision;
    if(!creatingRequest&&(!selected||!state.cases.some(item=>item.id===selected&&!item.locked&&item.step!==3&&item.step!==9)))selected=state.cases.find(item=>item.step!==3&&item.step!==9&&!item.locked)?.id||null;
    status.textContent=manual
      ?'Refresh complete · '+new Intl.DateTimeFormat('en-AE',{timeZone:'Asia/Dubai',hour:'2-digit',minute:'2-digit'}).format(new Date())+' Dubai time. Live records are current.'
      :'Connected to the live database. Read-only Rahati quotations refresh automatically.';
    render();
  }catch(error){status.textContent=error.message;}
  finally{$('refresh').disabled=false;}
}
$('refresh').addEventListener('click',()=>load(true));
const installApp=$('installApp');
if(installApp){
  let installPrompt;
  const hideInstall=()=>{installApp.hidden=true;installPrompt=null;};
  if(window.matchMedia('(display-mode: standalone)').matches||navigator.standalone)hideInstall();
  window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;});
  window.addEventListener('appinstalled',hideInstall);
  installApp.onclick=async()=>{
    if(installPrompt){const prompt=installPrompt;installPrompt=null;await prompt.prompt();if((await prompt.userChoice).outcome==='accepted')hideInstall();return;}
    const help=document.createElement('dialog');help.className='install-help';help.setAttribute('aria-labelledby','install-title');
    help.innerHTML='<h2 id="install-title">Install ABFM Snagging</h2><p><strong>iPhone or iPad:</strong> Open the site in Safari. Tap Share, then Add to Home Screen.</p><p><strong>Android, Windows or Mac:</strong> Open the site in Chrome or Edge and choose Install app or Add to Home Screen from the browser menu.</p><button type="button">Close</button>';
    document.body.append(help);help.querySelector('button').onclick=()=>help.close();help.addEventListener('close',()=>help.remove(),{once:true});help.showModal();
  };
}
if(globalThis.brand?.abfm)$('abfm').src=globalThis.brand.abfm;
load();
setInterval(()=>{if(!document.hidden&&!creatingRequest)load();},15000);
