'use strict';
const {StorageError}=require('./central-storage');
const {supplierStage}=require('./central-accounts');

const inputText=(value,length=1000)=>typeof value==='string'?value.trim().slice(0,length):'';
const cents=value=>Math.round(value*100);
function quotationAttachment(file){
    if(file!=null){
      const allowed=new Set(['application/pdf','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
      const match=typeof file?.data==='string'?file.data.match(/^data:(application\/pdf|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet);base64,([A-Za-z0-9+/]+={0,2})$/):null;
      if(typeof file?.name!=='string'||!file.name.trim()||!allowed.has(file.mime)||!match||match[1]!==file.mime){
        throw new StorageError(400,'Attach a PDF or Excel quotation file.');
      }
      const bytes=Buffer.from(match[2],'base64');
      if(!bytes.length||bytes.length>20*1024*1024)throw new StorageError(413,'The manual quotation attachment must be smaller than 20 MB.');
      return {name:file.name.replace(/[^A-Za-z0-9._ -]/g,'_').trim().slice(0,180),mime:file.mime,data:file.data};
    }
    return null;
}
function supplierNoticeTarget(caseRecord) {
  const lines=caseRecord.snags.filter(line=>line.source!=='Non-BOQ'&&!String(line.ref||'').startsWith('NBOQ-'));
  const centsTotal=lines.reduce((sum,line)=>sum+cents(line.rate*line.qty),0);
  if(!lines.length||!lines.every(line=>Number.isFinite(line.rate)&&Number.isFinite(line.qty))||
    !Number.isSafeInteger(centsTotal)||centsTotal<=0)return null;
  return Math.round(centsTotal*0.79)/100;
}
function reviewBoqCorrection(c,user,body,catalog,now=new Date()){
  if(!['abfm','operations'].includes(user.role))throw new StorageError(403,'Only ABFM may review a BOQ correction.');
  if(![3,4].includes(c.step)||c.award||c.bids.length)throw new StorageError(409,'BOQ corrections must be reviewed before the first quotation is submitted.');
  const pending=c.boqCorrection;
  if(!pending||pending.status!=='pending')throw new StorageError(409,'No pending BOQ correction.');
  const decision=body.decision;
  if(!['approve','reject'].includes(decision))throw new StorageError(400,'Choose approve or reject.');
  const original=c.snags[pending.index];
  if(!original||original.ref!==pending.original.ref)throw new StorageError(409,'The original scope changed. Review the case again.');
  if(decision==='approve'){
    const line=(catalog||[]).find(x=>x.ref===pending.replacement.ref);
    if(!line||!Number.isFinite(line.budget)||!Number.isFinite(line.rate)||line.budget!==pending.replacement.budget||line.rate!==pending.replacement.rate||line.unit!==pending.replacement.unit||line.description!==pending.replacement.description)
      throw new StorageError(409,'The approved BOQ changed. Reject the proposal and request a new one.');
    c.snags[pending.index]={...original,ref:line.ref,description:line.description,unit:line.unit,serial:line.serial||'',source:'BOQ',budget:line.budget,rate:line.rate,qty:pending.qty,proposedRahatiRate:pending.actualRate};
  }
  const entry={...pending,status:decision==='approve'?'approved':'rejected',reviewedBy:user.username||user.role,reviewedAt:now.toISOString(),reviewReason:inputText(body.reason,1000)};
  c.boqCorrectionHistory=[...(c.boqCorrectionHistory||[]),entry];
  delete c.boqCorrection;
  c.history.unshift({event:'BOQ correction '+entry.status+' · '+pending.original.ref+' → '+pending.replacement.ref+' · '+entry.reviewedBy,time:now.toISOString()});
}
function applySupplierAction(c,user,body,now=new Date(),catalog=[]) {
  const stage=supplierStage(user,c);
  const append=event=>c.history.unshift({event,time:now.toISOString()});
  if(body.action==='propose-boq-correction'&&stage==='quotation'){
    if(c.bids.length||c.award)throw new StorageError(409,'BOQ corrections are available before the first quotation submission.');
    if(c.boqCorrection?.status==='pending')throw new StorageError(409,'Wait for ABFM to review the pending correction.');
    const index=body.index,original=c.snags[index];
    if(!Number.isInteger(index)||index<0||!original||original.source==='Non-BOQ'||String(original.ref||'').startsWith('NBOQ-'))throw new StorageError(400,'Select an original BOQ item.');
    const replacement=catalog.find(line=>line.ref===body.ref);
    if(!replacement||replacement.ref===original.ref||!Number.isFinite(replacement.budget)||!Number.isFinite(replacement.rate))throw new StorageError(400,'Select a different approved BOQ item with valid pricing.');
    const qty=body.qty,actualRate=body.actualRate,reason=inputText(body.reason,1000);
    if(!Number.isFinite(qty)||qty<=0||qty>1e8||!Number.isFinite(actualRate)||actualRate<0||actualRate>1e8||cents(actualRate)/100!==actualRate||!reason)throw new StorageError(400,'Enter quantity, actual rate and the correction reason.');
    c.boqCorrection={status:'pending',index,original:structuredClone(original),replacement:{ref:replacement.ref,description:replacement.description,unit:replacement.unit,budget:replacement.budget,rate:replacement.rate},qty,actualRate,reason,proposedAt:now.toISOString(),proposedBy:user.username||user.supplier};
    append('Rahati proposed BOQ correction · '+original.ref+' → '+replacement.ref);
    return;
  }
  if(body.action==='quote-draft'&&stage==='quotation'){
    if(c.boqCorrection?.status==='pending')throw new StorageError(409,'Wait for the BOQ correction review before saving.');
    const validRates=values=>Array.isArray(values)&&values.length===c.snags.length&&values.every(v=>v===null||(Number.isFinite(v)&&v>=0&&v<=1e8));
    if(!validRates(body.rates)||!validRates(body.customerRates))throw new StorageError(400,'Check the draft rates and refresh the scope if it has changed.');
    const terms=Object.fromEntries(['date','validityDays','deliveryDays','completionDays'].map(key=>[key,inputText(body.details?.detailed?.[key],32)]));
    c.rahatiQuoteDraft={reference:inputText(body.reference,120),template:body.template==='standard'?'standard':'detailed',
      terms,manualAttachment:quotationAttachment(body.manualAttachment),lines:c.snags.map((s,i)=>({ref:s.ref,qty:s.qty,unit:s.unit,description:s.description,rate:body.rates[i],customerRate:body.customerRates[i]}))};
    return;
  }
  if(body.action==='quote'&&stage==='quotation'){
    if(c.boqCorrection?.status==='pending')throw new StorageError(409,'ABFM must review the pending BOQ correction before quotation submission.');
    const reference=inputText(body.reference,120), rates=body.rates;
    if(!reference||!Array.isArray(rates)||rates.length!==c.snags.length||!rates.length||rates.some(rate=>!Number.isFinite(rate)||rate<0||rate>1e8||cents(rate)/100!==rate)){
      throw new StorageError(400,'Enter a quotation reference and a valid rate for every quotation line.');
    }
    const suppliedCustomerRates=Array.isArray(body.customerRates)?body.customerRates:c.snags.map(()=>null);
    const customerRates=c.snags.map((line,index)=>{
      const nonBoq=line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-');
      return nonBoq?suppliedCustomerRates[index]??null:null;
    });
    if(suppliedCustomerRates.length!==c.snags.length||c.snags.some((line,index)=>{
      const nonBoq=line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-'),rate=customerRates[index];
      return nonBoq&&(!Number.isFinite(rate)||rate<0||rate>1e8||cents(rate)/100!==rate);
    })){
      throw new StorageError(400,'Enter a valid proposed client price for every Non-BOQ line.');
    }
    const clientRates=c.snags.map((line,index)=>{
      const nonBoq=line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-');
      return nonBoq?customerRates[index]:Math.ceil(rates[index]/.79*100)/100;
    });
    const manualAttachment=quotationAttachment(body.manualAttachment);
    if(user.supplier==='Rahati Bayti'&&!manualAttachment)throw new StorageError(400,'Attach your quotation in Rahati’s format (PDF or Excel) before submitting.');
    const total=c.snags.reduce((sum,line,index)=>sum+cents(rates[index]*line.qty),0)/100;
    const customerTotal=c.snags.reduce((sum,line,index)=>sum+cents(clientRates[index]*line.qty),0)/100;
    const keys=['date','recipient','address','phone','subject','requester','location','task','response','instructions','notes','payment','remarks','validityDays','deliveryDays','completionDays','scopeResponse','cleaningResponse','rectificationResponse','utilitiesResponse'];
    const details=Object.fromEntries(['detailed','standard'].filter(format=>body.details?.[format]).map(format=>[
      format,Object.fromEntries(keys.filter(key=>typeof body.details[format][key]==='string').map(key=>[key,inputText(body.details[format][key],2000)]))
    ]));
    const template=body.template==='standard'?'standard':'detailed';
    const quotationDetails=body.details?.[template];
    const quoteDate=typeof quotationDetails?.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(quotationDetails.date)&&Number.isFinite(Date.parse(quotationDetails.date));
    const validDays=value=>/^\d{1,3}$/.test(String(value||''))&&Number(value)>=1&&Number(value)<=365;
    if(user.supplier==='Rahati Bayti'&&quotationDetails&&(!quoteDate||!validDays(quotationDetails.validityDays)||!validDays(quotationDetails.deliveryDays)||!validDays(quotationDetails.completionDays))){
      throw new StorageError(400,'Enter the quotation date, offer validity, delivery period and completion period before submitting.');
    }
    c.bids.push({supplier:user.supplier,reference,rates,customerRates,total,customerTotal,manualAttachment,details,template});
    c.step=4;
    const resubmission=Boolean(c.quoteResubmissionRequested);
    delete c.rahatiQuoteDraft;
    delete c.quoteResubmissionRequested;
    append((resubmission?'Resubmitted quotation ':'Quotation ')+reference+' from '+user.supplier);
    return;
  }
  if((body.action==='wcr-draft'||body.action==='wcr-submit')&&stage==='reinspection'){
    const previous=c.wcrDraft||c.supplierWcr;
    if(!Array.isArray(body.lines)||body.lines.length!==c.snags.length)throw new StorageError(400,'The report does not match the work lines.');
    const reference=inputText(body.reference,120);
    if(body.signatureImage!=null&&!(typeof body.signatureImage==='string'&&/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(body.signatureImage))){
      throw new StorageError(400,'Choose a supported signature image.');
    }
    const signature={name:inputText(body.signer,160),image:body.signatureImage||previous?.signature?.image||''};
    const submitting=body.action==='wcr-submit';
    if(!reference||(submitting&&!signature.name))throw new StorageError(400,'Enter the WCR reference and sign before submitting.');
    const lines=c.snags.map((item,i)=>{
      const saved=previous?.lines?.[i];
      if(item.result==='Pass')return {work:saved?.work||'',after:item.after||''};
      const proposed=body.lines[i]?.after;
      if(proposed!=null&&!(typeof proposed==='string'&&/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(proposed))){
        throw new StorageError(400,'Choose a supported after photo.');
      }
      const after=proposed||saved?.after||item.after||'';
      if(submitting&&!after)throw new StorageError(400,'Add an after photo for '+item.ref+'.');
      return {after,work:inputText(body.lines[i]?.work,2000)};
    });
    const remarks=inputText(body.remarks,2000);
    if(!submitting){
      c.wcrDraft={reference,remarks,signature,lines:lines.map((line,i)=>({...line,after:line.after===c.snags[i].after?'':line.after}))};
      append('Supplier saved reinspection draft '+reference);
      return;
    }
    for(const [i,line] of c.snags.entries())if(line.result!=='Pass')line.after=lines[i].after;
    c.supplierWcr={reference,remarks,signature,lines:lines.map(line=>({work:line.work}))};
    delete c.wcrDraft;
    delete c.reinspectionVerification;
    c.wcr=reference;
    c.submitted=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Dubai'}).format(now);
    c.step=10;
    append('Supplier WCR '+reference+' submitted for reinspection');
    return;
  }
  throw new StorageError(403,'This case is no longer open for this supplier action.');
}
module.exports={applySupplierAction,supplierNoticeTarget,reviewBoqCorrection};
