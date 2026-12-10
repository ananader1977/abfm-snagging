'use strict';

// Keep supplier workspace bindings separate from the helpers loaded by app.js.
{
  let supplierState={revision:null,records:[]};
  let openCase,supplierFormEdited=false;
  document.addEventListener('input',event=>{if(event.target.closest('form'))supplierFormEdited=true;});
  const showError=message=>{
    const target=$('supplierError');
    if(target)target.textContent=message;
  };

  async function loadAssigned(message=''){
    const response=await fetch('/api/assigned',{cache:'no-store'});
    const result=await response.json();
    if(!response.ok)throw Error(result.error);
    supplierState=result;
    supplierFormEdited=false;
    if(!result.records.some(record=>record.id===openCase))openCase=result.records[0]?.id;
    renderAssigned(message);
    $('supplierStatus').textContent='Connected to the server.';
  }
  async function supplierWrite(record,action,data){
    const response=await fetch('/api/supplier-action',{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...data,caseId:record.id,revision:supplierState.revision,action})});
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'The server did not confirm the save.');
    return result.notifications||[];
  }
  function wireSubmit(form,handler){
    form.onsubmit=async event=>{
      event.preventDefault();
      const control=event.submitter||form.querySelector('button[type="submit"]');
      control.disabled=true;
      try{await handler(new FormData(form));}
      catch(error){showError(error.message);}
      finally{control.disabled=false;}
    };
  }
  function rahatiFileName(c,reference,view,template){
    const safe=value=>String(value||'').normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().replace(/[. ]+$/,'');
    return ['RB-QR',safe(c.client)||'Client',safe(reference)||'Quotation',view,safe(template)].filter(Boolean).join('-');
  }
  function printRahatiQuotation(c,reference,view,template){
    const previous=document.title,name=rahatiFileName(c,reference,view,template);
    let timer;
    const restore=()=>{document.title=previous;clearTimeout(timer);window.removeEventListener('afterprint',restore);};
    document.title=name;
    window.addEventListener('afterprint',restore,{once:true});
    timer=setTimeout(restore,120000);
    window.print();
  }
  function correctionPanel(record){
    const show=x=>'<div class="boq-correction-card"><strong>'+e(x.status==='pending'?'Pending ABFM approval':x.status==='approved'?'Approved correction':'Rejected correction')+'</strong><p class="'+(x.status==='rejected'?'':'boq-excluded')+'">'+e(x.original.ref+' · '+x.original.description+' · '+x.original.qty+' '+x.original.unit)+'</p><p>'+e(x.replacement.ref+' · '+x.replacement.description+' · '+x.qty+' '+x.replacement.unit)+'</p><p>Proposed actual rate: '+money(x.actualRate)+'</p><p>'+e(x.reason)+'</p>'+(x.reviewReason?'<p>'+e(x.reviewReason)+'</p>':'')+'</div>';
    const history=(record.boqCorrectionHistory||[]).map(show).join('');
    if(record.boqCorrection)return '<section><h2>BOQ correction</h2>'+show(record.boqCorrection)+history+'<p>Quotation submission resumes after ABFM reviews this correction.</p></section>';
    if(!record.canCorrectBoq)return history?'<section><h2>BOQ correction history</h2>'+history+'</section>':'';
    const options=record.items.map((line,i)=>isNonBoq(line)?'':'<option value="'+i+'">'+e(line.ref+' · '+line.description)+'</option>').join('');
    if(!options||!supplierState.correctionCatalog?.length)return history;
    return '<section><h2>BOQ corrections</h2><p class="meta">Use Reject / replace BOQ beside an incorrect snag to propose an approved replacement. ABFM approval is required before quotation submission.</p>'+history+'<details id="supplierCorrectionPanel"><summary>Propose replacement BOQ item</summary><form id="supplierCorrection"><label>Original BOQ<select name="index">'+options+'</select></label><label>Replacement approved BOQ reference<input name="ref" list="approvedCorrectionRefs" required autocomplete="off"></label><datalist id="approvedCorrectionRefs">'+supplierState.correctionCatalog.map(l=>'<option value="'+e(l.ref)+'">'+e(l.description)+'</option>').join('')+'</datalist><p id="correctionBudget" class="meta"></p><label>Quantity<input name="qty" type="number" min=".01" step="any" required></label><label>Actual quotation rate (AED)<input name="actualRate" type="number" min="0" step=".01" required></label><label>Reason<textarea name="reason" required maxlength="1000"></textarea></label><button type="submit">Reject original &amp; submit replacement for approval</button></form></details></section>';
  }
  function quotationForm(record,c){
    const savedQuote=record.quotations?.at(-1);
    const savedDetails=savedQuote?.details?.detailed||savedQuote?.details?.standard||{};
    const quoteTerms='<fieldset class="supplier-quotation-terms"><legend>Quotation details required before preview</legend>'+
      '<label>Quotation date<input name="date" type="date" required value="'+e(savedDetails.date||'')+'"></label>'+
      '<label>Offer validity (days)<input name="validityDays" type="number" min="1" max="365" step="1" required value="'+e(savedDetails.validityDays||'')+'"></label>'+
      '<label>Delivery period from receipt of P.O. and permit (days)<input name="deliveryDays" type="number" min="1" max="365" step="1" required value="'+e(savedDetails.deliveryDays||'')+'"></label>'+
      '<label>Work completion period from permit and advance payment (days)<input name="completionDays" type="number" min="1" max="365" step="1" required value="'+e(savedDetails.completionDays||'')+'"></label></fieldset>';
    const hasNonBoq=record.items.some(line=>line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-'));
    const nonBoqNotice=hasNonBoq?'<p class="supplier-discount-notice"><strong>Non-BOQ pricing:</strong> Enter your actual cost and proposed customer price for each custom scope. Non-BOQ client prices are included in the overall target. The agreed 20% net rate instruction applies.</p>':'';
    const lines=record.items.map((line,i)=>{
      const nonBoq=line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-');
      const rate='<label class="supplier-rate-field"><span>'+(nonBoq?'Actual cost (AED)':'Vendor rate (AED)')+'</span><input name="rate'+i+'" type="number" min="0" max="100000000" step=".01" value="'+(Number.isFinite(line.proposedRahatiRate)?line.proposedRahatiRate:Number.isFinite(line.vendorBudget)?line.vendorBudget:'')+'" required></label>'+
        (nonBoq?'<label class="supplier-rate-field"><span>Client price (AED; enter 0 if not quoting)</span><input name="customerRate'+i+'" type="number" min="0" max="100000000" step=".01" required></label>':'');
      return [String(i+1),(nonBoq?'<strong class="nonboq-badge">NON-BOQ</strong>':'BOQ'),e(line.ref),e(line.description),e(line.unit),String(line.qty),photo(line.before,'Before'),rate+(record.canCorrectBoq&&!record.boqCorrection&&!nonBoq?'<button type="button" class="secondary boq-replace-action" data-replace-index="'+i+'">Reject / replace BOQ</button>':'')];
    });
    const lineTable=caseRows(['Snag No.','Type','Reference','Scope of work','Unit','Qty','Before photo','Rahati rate'],lines,true);
    return '<p>'+e(record.instructions||'')+'</p>'+nonBoqNotice+'<form id="supplierQuote">'+'<label>Quotation reference<input name="reference" type="text" maxlength="500" placeholder="add reference" class="quotation-reference-input" required></label>'+quoteTerms+
      lineTable+
      '<label class="manual-quotation-upload">Attach your quotation in Rahati’s format (PDF or Excel; required before submission)<input name="manualQuote" type="file" accept=".pdf,.xlsx,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label><small class="manual-quotation-help">This file is saved for reference and can be downloaded alongside the actual-cost and client-price quotations.</small>'+
      '<p id="supplierTarget" role="status"></p><label>Quotation format<select name="template"><option value="detailed">Detailed RFQ and rectification</option><option value="standard">Standard service quotation</option></select></label>'+
      '<button id="supplierPreviewActual" type="button">Preview actual-cost quotation</button><button id="supplierPreviewClient" type="button">Preview client-price quotation</button><button id="saveQuoteDraft" type="button" class="secondary">Save draft</button><button type="submit">Submit quotation</button></form>';
  }
  function previewSupplierQuotation(c,reference,rates,customerRates,template,view,onReference){
    const dialog=document.createElement('dialog');
    dialog.className='rahati-quotation-dialog';
    const render=()=>{
      const client=view==='client';
      const sheet=client
        ?rahatiQuotationDocument(c,reference,customerRates,template,[],true)
        :rahatiQuotationDocument(c,reference,rates,template,customerRates,false,true);
      dialog.innerHTML=sheet+
        '<p><strong>'+ (client?'Client-price quotation preview':'Actual-cost quotation preview')+'</strong></p>'+
        '<button class="actual secondary" type="button">Actual-cost quotation</button> <button class="client secondary" type="button">Client-price quotation</button> '+
        '<button class="print" type="button">Print / Save PDF</button> <button class="excel secondary" type="button">Download Excel</button> '+
        '<button class="dismiss secondary" type="button">Close</button>';
      dialog.querySelector('.actual').onclick=()=>{view='actual';render();};
      dialog.querySelector('.client').onclick=()=>{view='client';render();};
      dialog.querySelector('.print').onclick=()=>printRahatiQuotation(c,reference,client?'Client':'Actual',template);
      dialog.querySelector('.excel').onclick=()=>downloadQuotationExcel(dialog,rahatiFileName(c,reference,client?'Client':'Actual',template));
      dialog.querySelector('.dismiss').onclick=()=>dialog.close();
    };
    render();
    document.body.append(dialog);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.showModal();
  }
  function viewSubmittedQuotation(c,quotation,view='actual'){
    const template=quotation.template==='standard'?'standard':'detailed';
    c.rahatiQuotationDetails=quotation.details||{};
    const dialog=document.createElement('dialog');
    dialog.className='rahati-quotation-dialog';
    const render=()=>{
      const client=view==='client';
      dialog.innerHTML=(client
        ?rahatiQuotationDocument(c,quotation.reference,quotation.customerRates?.map((rate,i)=>Number.isFinite(rate)?rate:(quotation.rates[i]>0?Math.ceil(quotation.rates[i]/.79*100)/100:0))||[],template,[],true)
        :rahatiQuotationDocument(c,quotation.reference,quotation.rates,template,quotation.customerRates||[],false,true))+
        '<p><strong>'+(client?'Client-price quotation':'Actual-cost quotation')+'</strong></p>'+
        '<button class="actual secondary" type="button">Actual-cost quotation</button> <button class="client secondary" type="button">Client-price quotation</button> '+
        '<button class="print" type="button">Print / Save PDF</button> <button class="excel secondary" type="button">Download Excel</button> '+
        (quotation.manualAttachment?.data?'<button class="manual secondary" type="button">Download manual quotation</button> ':'')+
        '<button class="dismiss secondary" type="button">Close</button>';
      dialog.querySelector('.actual').onclick=()=>{view='actual';render();};
      dialog.querySelector('.client').onclick=()=>{view='client';render();};
      dialog.querySelector('.print').onclick=()=>printRahatiQuotation(c,quotation.reference,client?'Client':'Actual',template);
      dialog.querySelector('.excel').onclick=()=>downloadQuotationExcel(dialog,rahatiFileName(c,quotation.reference,client?'Client':'Actual',template));
      const manual=dialog.querySelector('.manual');
      if(manual)manual.onclick=()=>downloadManualQuote(quotation.manualAttachment);
      dialog.querySelector('.dismiss').onclick=()=>dialog.close();
    };
    render();
    document.body.append(dialog);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.showModal();
  }
  function downloadManualQuote(file){
    if(!file?.data?.startsWith('data:'))return;
    const link=document.createElement('a');
    link.href=file.data;link.download=String(file.name||'Rahati-quotation').replace(/[\\/]/g,'');
    document.body.append(link);link.click();link.remove();
  }
  async function readManualQuote(file){
    if(!file?.size)return null;
    if(file.size>20*1024*1024)throw Error('The manual quotation must be smaller than 20 MB.');
    const isPdf=file.type==='application/pdf'||/\.pdf$/i.test(file.name);
    const isXlsx=file.type==='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'||/\.xlsx$/i.test(file.name);
    if(!isPdf&&!isXlsx)throw Error('Choose a PDF or Excel .xlsx quotation file.');
    const mime=isPdf?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const data=await new Promise((resolve,reject)=>{
      const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error('The manual quotation file could not be read.'));reader.readAsDataURL(file);
    });
    if(!String(data).startsWith('data:'+mime+';base64,'))throw Error('The manual quotation file format is invalid.');
    return {name:file.name,mime,data};
  }
  function viewSubmittedWcr(c,record){
    const signed=record.supplierReport;
    if(!signed)return;
    const dialog=document.createElement('dialog');
    dialog.className='inspection-dialog';
    dialog.innerHTML='<div class="inspection-document"><h2>Rahati Bayti Work Completion Report</h2>'+
      '<p>WCR reference: '+e(signed.reference)+' · Case: '+e(record.id)+' · Site: '+e(record.site)+'</p>'+
      '<p class="inspection-comment"><strong>Report remarks:</strong> '+e(signed.remarks||'–')+'</p>'+
      rows(['BOQ Ref.','Work details','Before photo','After photo','Supplier remarks'],record.items.map((line,i)=>[
        e(line.ref),e(line.description),photo(line.before,'Before'),photo(line.after,'After'),e(signed.lines?.[i]?.work||'')
      ]))+reinspectionSignatures(c,signed,record.verification)+'</div>'+
      '<button class="print" type="button">Print / Save PDF</button> <button class="dismiss secondary" type="button">Close</button>';
    document.body.append(dialog);
    dialog.querySelector('.print').onclick=()=>window.print();
    dialog.querySelector('.dismiss').onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.showModal();
  }
  function latestSupplierDraft(record,c){
    const draft=record.reportDraft||record.supplierReport;
    return {reference:draft?.reference||record.wcrReference||'',remarks:draft?.remarks||'',
      lines:record.items.map((line,i)=>({work:draft?.lines?.[i]?.work||'',after:draft?.lines?.[i]?.after||line.after||''})),
      signature:{name:draft?.signature?.name||'',image:draft?.signature?.image||''}};
  }
  function reinspectionForm(record,c){
    const draft=latestSupplierDraft(record,c);
    return '<form id="supplierWcr">'+field('reference','Supplier WCR reference','text','value="'+e(draft.reference)+'"')+
      '<label>Report remarks<textarea name="remarks">'+e(draft.remarks)+'</textarea></label>'+
      '<label>Supplier signature (type full name)<input name="signer" value="'+e(draft.signature.name)+'"></label>'+
      '<label>Upload handwritten signature (optional)<input type="file" name="signatureImage" accept="image/jpeg,image/png,image/webp"></label>'+
      record.items.map((line,i)=>line.result==='Pass'?'<fieldset><legend>'+e(line.ref)+' · '+e(line.description)+'</legend><p>Verified · Pass</p></fieldset>':'<fieldset><legend>'+e(line.ref)+' · '+e(line.description)+'</legend><p class="meta">'+e(line.qty)+' '+e(line.unit)+'</p>'+photo(line.before,'Before')+photo(draft.lines[i].after||line.after,'Saved after photo')+
        upload('after'+i,'After photo')+
        (draft.lines[i].after?'<p>After photo is saved.</p>':'')+
        '<label>Work completed / remarks<textarea name="work'+i+'">'+e(draft.lines[i].work)+'</textarea></label></fieldset>').join('')+
      '<button type="button" id="supplierWcrPreview">Save draft and preview WCR</button><button type="submit">Submit Work Completion Report to ABFM</button></form>';
  }
  const caseList=$('supplierCases');
  const caseSearch=$('caseSearch');
  const stageFilter=$('stageFilter');
  const casePagination=document.querySelector('.case-pagination');
  const previousCasePage=casePagination.querySelector('[data-page-step="-1"]');
  const nextCasePage=casePagination.querySelector('[data-page-step="1"]');
  const casePageSummary=casePagination.querySelector('.case-page-summary');
  let casePage=0,renderedPageSize=0;

  steps.forEach((label,index)=>{
    const option=document.createElement('option');
    option.value=String(index);
    option.textContent=label;
    stageFilter.append(option);
  });

  function matchingCases(){
    const words=caseSearch.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return supplierState.records.filter(record=>{
      if(stageFilter.value!==''&&String(record.step)!==stageFilter.value)return false;
      if(!words.length)return true;
      const searchText=[record.id,record.tenantName,record.building,record.site,record.client,
        record.quotationReference,record.inspection,record.reinstatement,steps[record.step],
        ...(record.items||[]).flatMap(item=>[item.ref,item.description]),
        ...(record.quotations||[]).map(quote=>quote.reference)].filter(Boolean).join(' ').toLocaleLowerCase();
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
      if(record.id===openCase)button.setAttribute('aria-current','true');
      button.textContent=[record.id,record.tenantName,record.building,record.site,steps[record.step]]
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
    renderAssigned();
  }
  caseSearch.addEventListener('input',resetCaseSearchPage);
  stageFilter.addEventListener('change',resetCaseSearchPage);
  caseList.addEventListener('click',event=>{
    const button=event.target.closest('button[data-case-id]');
    if(!button||button.disabled)return;
    openCase=button.dataset.caseId;
    renderAssigned();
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

  function submittedQuotations(record){
    const quotes=record.quotations||[];
    if(!quotes.length)return '';
    return '<section><h2>Submitted quotations</h2>'+
      quotes.map((quote,index)=>'<p><button type="button" class="view-supplier-quote" data-quote="'+index+'">View quotation · '+e(quote.reference)+'</button></p>').join('')+
      (record.stage==='quotation-submitted'?'<p class="status">Read-only · Submitted to Operations.</p>':'')+'</section>';
  }
  function renderAssigned(message=''){
    if(supplierState.revision===null)return;
    const visible=matchingCases();
    if(openCase&&!visible.some(record=>record.id===openCase))openCase=null;
    renderCaseList(visible);
    const record=visible.find(row=>row.id===openCase);
    const detail=$('supplierDetail');
    const banner='<p role="status">'+e(message)+'</p><p id="supplierError" class="error" role="alert"></p>';
    if(!record){detail.innerHTML='<article><h1>'+(visible.length?'Select a case':'No matching cases')+'</h1>'+banner+'</article>';return;}
    const c={id:record.id,site:record.site,client:record.client,contact:record.contact,building:record.building,tenantName:record.tenantName||'',
      inspection:record.inspection,reinstatement:record.reinstatement,request:record.request,quotationReference:record.quotationReference,
      order:record.order,started:record.started,submitted:record.submitted,award:'Rahati Bayti',snags:record.items,rahatiQuotationDetails:record.quotations?.at(-1)?.details||{},rfq:{instructions:record.instructions,deadline:record.deadline}};
    const signedWcr=record.supplierReport?'<section><h2>Submitted signed WCR</h2><p>'+e(record.supplierReport.reference)+'</p>'+
      '<button type="button" id="viewSupplierSignedWcr">View / print signed WCR</button></section>':'';
    const workflow='<ol class="steps">'+steps.map((label,index)=>'<li'+(index===record.step?' aria-current="step"':'')+'>'+e(label)+'</li>').join('')+'</ol>';
    const caseInfo='<p class="meta">'+[record.id,record.client,record.contact,record.building||record.site,record.tenantName].filter(Boolean).map(e).join(' · ')+'</p>'+
      '<details class="supplier-case-details"><summary>Case details</summary><p><strong>Quotation reference:</strong> '+e(record.quotationReference||'—')+'</p>'+
      '<p><strong>Request:</strong> '+e(record.request||'—')+'</p>'+
      '<p><strong>CAFM:</strong> '+e(record.inspection||'—')+(record.reinstatement?' / '+e(record.reinstatement):'')+'</p></details>';
    detail.innerHTML='<article><h1>'+e(record.site)+'</h1>'+caseInfo+'<h2>Workflow stages</h2>'+workflow+banner+
      (record.step>=3&&record.items?.length?'<button type="button" id="viewRfqDocument">RFQ document · Print / Save PDF</button> ':'')+
      submittedQuotations(record)+signedWcr+correctionPanel(record)+
      (record.stage==='quotation'?(record.boqCorrection?'':quotationForm(record,c)):record.stage==='reinspection'?'':caseRows(['Snag No.','Line type','Reference','Scope of work','Unit','Qty','Before photo'],record.items.map((line,i)=>[
        i+1,(line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-'))?'<strong class="nonboq-badge">NON-BOQ CUSTOM SCOPE</strong>':'BOQ',
        e(line.ref),e(line.description),e(line.unit),line.qty,photo(line.before,'Before')
      ])))+(record.stage==='reinspection'?reinspectionForm(record,c):
        record.stage==='quotation-submitted'?'':
        record.stage==='award-status'?'<p>Your quotation and case status are available above while ABFM processes approval and authorization.</p>':
        record.stage==='completed'?'<p>Work is signed off. Your quotation and submitted signed WCR remain available above.</p>':
        '<p>Your report was submitted and is awaiting ABFM Engineer verification.</p>')+'</article>';
    detail.querySelectorAll('.view-supplier-quote').forEach(button=>button.onclick=()=>{
      const quote=record.quotations[Number(button.dataset.quote)];
      if(quote)viewSubmittedQuotation(c,quote,button.dataset.view||'actual');
    });
    detail.querySelectorAll('.download-manual-quote').forEach(button=>button.onclick=()=>{
      const quote=record.quotations[Number(button.dataset.quote)];
      if(quote)downloadManualQuote(quote.manualAttachment);
    });
    const viewWcr=$('viewSupplierSignedWcr');
    if(viewWcr)viewWcr.onclick=()=>viewSubmittedWcr(c,record);
    const viewRfq=$('viewRfqDocument');
    if(viewRfq)viewRfq.onclick=()=>report(c,'RFQ document');
    const correction=$('supplierCorrection');
    if(correction){
      const original=()=>record.items[Number(correction.elements.index.value)];
      const setQty=()=>{correction.elements.qty.value=original()?.qty||'';};
      const setReplacement=()=>{
        const line=supplierState.correctionCatalog.find(l=>l.ref===correction.elements.ref.value);
        $('correctionBudget').textContent=line?line.description+' · '+line.unit+' · Approved vendor budget: '+money(line.budget):'Select an approved BOQ reference.';
        correction.elements.actualRate.value=line?line.budget:'';
      };
      correction.elements.index.onchange=setQty;setQty();
      detail.querySelectorAll('[data-replace-index]').forEach(button=>button.onclick=()=>{
        correction.elements.index.value=button.dataset.replaceIndex;setQty();
        correction.elements.ref.value='';correction.elements.actualRate.value='';correction.elements.reason.value='';$('correctionBudget').textContent='';
        $('supplierCorrectionPanel').open=true;
        correction.scrollIntoView({behavior:'smooth',block:'start'});correction.elements.ref.focus({preventScroll:true});
      });
      correction.elements.ref.onchange=setReplacement;
      wireSubmit(correction,async fields=>{
        const ref=String(fields.get('ref')||'').trim();
        if(!supplierState.correctionCatalog.some(l=>l.ref===ref))throw Error('Select an approved BOQ reference.');
        const notifications=await supplierWrite(record,'propose-boq-correction',{index:Number(fields.get('index')),ref,qty:Number(fields.get('qty')),actualRate:readRate(fields.get('actualRate')),reason:String(fields.get('reason')||'')});
        const notices=notifications.filter(item=>item.event==='boq-approval-requested');
        await loadAssigned(notices.length&&notices.every(item=>item.status==='sent')?'BOQ change submitted. Operations has been emailed.':'BOQ change submitted. The Operations email could not be confirmed.');
      });
    }
    const quote=$('supplierQuote');
    if(quote){
      const draft=record.quoteDraft;
      if(draft){
        quote.elements.reference.value=draft.reference;
        quote.elements.template.value=draft.template;
        for(const [name,value] of Object.entries(draft.terms))quote.elements[name].value=value;
        record.items.forEach((item,i)=>{
          const line=draft.lines[i];
          if(!line||['ref','qty','unit','description'].some(key=>line[key]!==item[key]))return;
          quote.elements['rate'+i].value=line.rate??'';
          if(quote.elements['customerRate'+i])quote.elements['customerRate'+i].value=line.customerRate??'';
        });
        if(draft.manualAttachment)quote.elements.manualQuote.after(document.createTextNode('Saved attachment: '+draft.manualAttachment.name));
      }
      const rates=()=>record.items.map((_,i)=>readRate(quote.elements['rate'+i].value));
      const quotationDetailValues=()=>{
        const fields={date:quote.elements.date.value,validityDays:quote.elements.validityDays.value,
          deliveryDays:quote.elements.deliveryDays.value,completionDays:quote.elements.completionDays.value};
        return {detailed:{...fields},standard:{...fields}};
      };
      const customerRates=()=>record.items.map((line,i)=>(line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-'))?readRate(quote.elements['customerRate'+i].value):null);
      const clientRates=()=>{
        const actual=rates(),proposed=customerRates();
        return record.items.map((line,i)=>{
          const nonBoq=line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-');
          return nonBoq?proposed[i]:actual[i]!==null?Math.ceil(actual[i]/.79*100)/100:null;
        });
      };
      const update=()=>{
        const target=$('supplierTarget'),current=rates(),proposed=customerRates();
        const nonBoq=record.items.map((line,index)=>({line,index})).filter(({line})=>line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-'));
        if(nonBoq.some(({index})=>proposed[index]===null)){target.classList.remove('error');target.textContent='Enter a client price for each Non-BOQ line to calculate the target.';return;}
        const boqCount=record.items.length-nonBoq.length;
        if(boqCount&&!Number.isFinite(record.targetBudget)){target.classList.remove('error');target.textContent='ABFM target budget is unavailable.';return;}
        if(current.some(rate=>rate===null)){target.classList.remove('error');target.textContent='Enter all Rahati rates to check the overall target.';return;}
        const targetBudget=(Number.isFinite(record.targetBudget)?record.targetBudget:0)+nonBoq.reduce((sum,{line,index})=>sum+Math.round(proposed[index]*line.qty*.79*100)/100,0);
        const offered=record.items.reduce((sum,line,index)=>sum+Math.round(current[index]*line.qty*100)/100,0);
        const over=offered>targetBudget+.005;
        target.classList.toggle('error',over);
        target.textContent='ABFM target budget: '+money(targetBudget)+' before VAT. Rahati offered price: '+money(offered)+'. '+(over?'Over target.':'Within target.');
      };
      quote.addEventListener('input',event=>{
        const match=event.target.name?.match(/^rate(\d+)$/);
        if(match){
          const i=Number(match[1]),line=record.items[i],nonBoq=line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-');
          const customer=quote.elements['customerRate'+i];
          if(!nonBoq&&customer?.dataset.suggested==='true'){
            const value=readRate(event.target.value);
            customer.value=value>0?(Math.ceil(value/.79*100)/100).toFixed(2):'';
          }
        }
        if(event.target.name?.startsWith('customerRate'))delete event.target.dataset.suggested;
        update();
      });
      update();
      const preview=(view)=>{
        if(!quote.reportValidity())return;
        const current=rates(),proposed=customerRates(),client=clientRates();
        if(current.some(rate=>rate===null)||proposed.some((rate,i)=>(record.items[i].source==='Non-BOQ'||String(record.items[i].ref||'').startsWith('NBOQ-'))&&rate===null))return showError('Enter all Rahati rates and each Non-BOQ client price.');
        c.rahatiQuotationDetails=quotationDetailValues();
        previewSupplierQuotation(c,quote.elements.reference.value.trim(),current,client,quote.elements.template.value,view);
      };
      $('supplierPreviewActual').onclick=()=>preview('actual');
      $('supplierPreviewClient').onclick=()=>preview('client');
      const draftButton=$('saveQuoteDraft');
      draftButton.onclick=async ()=>{
        const submit=quote.querySelector('button[type="submit"]');
        draftButton.disabled=submit.disabled=true;
        try{
          const fields=new FormData(quote),file=fields.get('manualQuote');
          const manualAttachment=file?.size?await readManualQuote(file):draft?.manualAttachment||null;
          await supplierWrite(record,'quote-draft',{reference:fields.get('reference'),rates:rates(),customerRates:customerRates(),template:fields.get('template'),details:quotationDetailValues(),manualAttachment});
          await loadAssigned('Quotation draft saved. Reopen this case to continue.');
        }catch(error){showError(error.message);}
        finally{draftButton.disabled=submit.disabled=false;}
      };
      wireSubmit(quote,async fields=>{
        const file=fields.get('manualQuote');
        const manualAttachment=file?.size?await readManualQuote(file):draft?.manualAttachment;
        if(!manualAttachment)throw Error('Attach your quotation in Rahati’s format (PDF or Excel) before submitting.');
        await supplierWrite(record,'quote',{reference:fields.get('reference'),rates:rates(),customerRates:customerRates(),
          manualAttachment,template:fields.get('template'),details:quotationDetailValues()});
        await loadAssigned('Your actual-cost and client-price quotations were submitted to ABFM.');
      });
    }
    const wcr=$('supplierWcr');
    if(wcr){
      const draft=latestSupplierDraft(record,c);
      const collect=async fields=>({
        reference:fields.get('reference'),remarks:fields.get('remarks'),signer:fields.get('signer'),
        signatureImage:fields.get('signatureImage')?.size?await readPhoto(fields.get('signatureImage')):null,
        lines:await Promise.all(record.items.map(async (_,i)=>{
          const file=selectedPhoto(Object.fromEntries(fields),'after'+i);
          return {work:fields.get('work'+i)??draft.lines[i].work,after:file?.size?await readPhoto(file):null};
        }))
      });
      $('supplierWcrPreview').onclick=async ()=>{
        if(!wcr.reportValidity())return;
        const control=$('supplierWcrPreview'),submit=wcr.querySelector('button[type="submit"]');
        control.disabled=submit.disabled=true;
        try{
          const data=await collect(new FormData(wcr));
          await supplierWrite(record,'wcr-draft',data);
          await loadAssigned('Draft saved to the server.');
          const refreshed=supplierState.records.find(item=>item.id===record.id);
          if(refreshed)previewSupplierWcr(c,latestSupplierDraft(refreshed,c));
        }catch(error){showError(error.message);}
        finally{control.disabled=submit.disabled=false;}
      };
      wireSubmit(wcr,async fields=>{
        const notifications=await supplierWrite(record,'wcr-submit',await collect(fields));
        const emailFailed=notifications.some(item=>item.status!=='sent');
        await loadAssigned(emailFailed
          ?'Report submitted for ABFM Engineer reinspection. Email confirmation could not be delivered; contact ABFM.'
          :'Report submitted for ABFM Engineer reinspection.');
      });
    }
  }
  $('supplierRefresh').onclick=async()=>{
    const refresh=$('supplierRefresh');
    refresh.disabled=true;
    try{
      await loadAssigned();
      $('supplierStatus').textContent='Refresh complete. Assigned cases are current.';
    }catch(error){$('supplierStatus').textContent=error.message;}
    finally{refresh.disabled=false;}
  };
  loadAssigned().catch(error=>{
    $('supplierDetail').innerHTML='<article><p id="supplierError" class="error" role="alert"></p></article>';
    $('supplierStatus').textContent=error.message;
    showError(error.message);
  });
  setInterval(()=>{if(!document.hidden&&!supplierFormEdited&&!document.querySelector('dialog[open]'))loadAssigned().catch(error=>showError(error.message));},15000);
}
