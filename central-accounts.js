'use strict';
const {randomBytes,scrypt,timingSafeEqual}=require('node:crypto');
const {promisify}=require('node:util');
const {approvedRate}=require('./boq-pricing');
const derive=promisify(scrypt);
const propertiesOf=user=>Array.isArray(user.properties)?user.properties:[];
const allowedClientCase=(user,c)=>propertiesOf(user).some(scope=>scope.client===c.client&&scope.site===c.site);
function supplierStage(user,c){
  if(user.role!=='rahati'||user.supplier!=='Rahati Bayti'||c.noWork)return null;
  const hasQuote=c.bids.some(bid=>bid.supplier===user.supplier);
  if((c.step===3||c.step===4)&&c.quoteResubmissionRequested&&!c.award&&c.rfq)return 'quotation';
  if((c.step===3||c.step===4)&&!hasQuote&&!c.award&&c.rfq)return 'quotation';
  if(c.step===4&&hasQuote&&!c.award)return 'quotation-submitted';
  if(c.award!==user.supplier)return null;
  if(c.step>=5&&c.step<=8)return 'award-status';
  if(c.step===9)return 'reinspection';
  if(c.step===10)return 'engineer-review';
  if(c.step===11)return 'completed';
  return null;
}
const activeSupplierCase=(user,c)=>Boolean(supplierStage(user,c));

async function passwordDigest(password,salt=randomBytes(16).toString('hex')){
  const hash=await derive(password,salt,64);
  return salt+':'+hash.toString('hex');
}
async function verifyPassword(password,stored){
  const [salt,digest]=String(stored||'').split(':');
  if(!/^[a-f0-9]{32}$/.test(salt||'')||!/^[a-f0-9]{128}$/.test(digest||''))return false;
  const candidate=Buffer.from((await passwordDigest(password,salt)).split(':')[1],'hex');
  return timingSafeEqual(Buffer.from(digest,'hex'),candidate);
}
function supplierCase(c,user,catalog){
  const approved=new Map((catalog||[]).map(line=>[line.ref,line]));
  const submitting=c.award===user.supplier;
  const canCorrect=false;
  const publicCorrection=entry=>({status:entry.status,index:entry.index,original:{ref:entry.original.ref,description:entry.original.description,qty:entry.original.qty,unit:entry.original.unit},replacement:{ref:entry.replacement.ref,description:entry.replacement.description,unit:entry.replacement.unit,budget:entry.replacement.budget},qty:entry.qty,actualRate:entry.actualRate,reason:entry.reason,reviewReason:entry.reviewReason});
  return {
    id:c.id,site:c.site,tenantName:c.tenantName||'',step:c.step,stage:supplierStage(user,c),deadline:c.rfq?.deadline,instructions:c.rfq?.instructions,
    client:c.client,contact:c.contact,building:c.building,inspection:c.inspection,reinstatement:c.reinstatement,
    request:c.request,quotationReference:c.quotationReference,order:c.order,started:c.started,submitted:c.submitted,
    canCorrectBoq:canCorrect,boqCorrection:c.boqCorrection?publicCorrection(c.boqCorrection):null,boqCorrectionHistory:(c.boqCorrectionHistory||[]).map(publicCorrection),
    items:c.snags.map(item=>({
      proposedRahatiRate:Number.isFinite(item.proposedRahatiRate)?item.proposedRahatiRate:null,
      ref:item.ref,source:item.source||'BOQ',description:item.description,location:item.location,unit:item.unit,qty:item.qty,
      ...(user.supplier==='Rahati Bayti'&&item.source!=='Non-BOQ'&&!String(item.ref||'').startsWith('NBOQ-')?{rate:approvedRate(item,catalog)}:{}),
      vendorBudget:item.source!=='Non-BOQ'&&!String(item.ref||'').startsWith('NBOQ-')?(Number.isFinite(approved.get(item.ref)?.budget)?approved.get(item.ref).budget:(catalog==null&&Number.isFinite(item.budget)?item.budget:null)):null,before:item.before,
      ...(submitting?{after:item.after,result:item.result}:{})
    })),
    ...(supplierStage(user,c)==='quotation'&&c.rahatiQuoteDraft?{quoteDraft:c.rahatiQuoteDraft}:{}),
    quotations:c.bids.filter(bid=>bid.supplier===user.supplier).map(bid=>({
      reference:bid.reference,scope:bid.scope,rates:bid.rates,customerRates:bid.customerRates||[],contractorRemarks:bid.contractorRemarks||[],total:bid.total,customerTotal:bid.customerTotal,manualAttachment:bid.manualAttachment||null,template:bid.template||'detailed',details:bid.details||{}
    })),
    ...(submitting?{workOrder:c.order,wcrReference:c.wcr,reportDraft:c.wcrDraft?{reference:c.wcrDraft.reference,remarks:c.wcrDraft.remarks,signature:{name:c.wcrDraft.signature?.name,image:c.wcrDraft.signature?.image},lines:c.wcrDraft.lines?.map(line=>({work:line.work,after:line.after}))}:null,supplierReport:c.supplierWcr?{reference:c.supplierWcr.reference,remarks:c.supplierWcr.remarks,signature:{name:c.supplierWcr.signature?.name,image:c.supplierWcr.signature?.image},lines:c.supplierWcr.lines?.map(line=>({work:line.work}))}:null,verification:c.reinspectionVerification?{engineer:c.reinspectionVerification.engineer,date:c.reinspectionVerification.date,signature:{name:c.reinspectionVerification.signature?.name,image:c.reinspectionVerification.signature?.image}}:null}:{}),
  };
}
function clientCase(c){
  const quotation=c.step>=7?c.quotationDetails?.client:null;
  return {
    id:c.id,client:c.client,site:c.site,step:c.step,
    ...(quotation?{quotation:{
      reference:quotation.reference,subject:quotation.subject,validity:quotation.validity,
      completion:quotation.completion,warranty:quotation.warranty,payment:quotation.payment,
      lines:c.snags.map(item=>({ref:item.ref,description:item.description,unit:item.unit,qty:item.qty,sellingRate:item.rate}))
    }}:{})
  };
}
function assignedRecords(state,user){
  if(user.role==='rahati')return state.cases.filter(c=>activeSupplierCase(user,c)).map(c=>supplierCase(c,user,state.catalog));
  if(user.role==='client')return state.cases.filter(c=>allowedClientCase(user,c)).map(clientCase);
  return [];
}
// Keep the existing case filters and search words, but exclude every binary attachment.
function supplierCaseSummary(record){
  const keys=['id','site','tenantName','building','client','step','stage','quotationReference','inspection','reinstatement'];
  return {...Object.fromEntries(keys.filter(key=>record[key]!==undefined).map(key=>[key,record[key]])),summaryOnly:true,
    searchTerms:[...(record.items||[]).flatMap(item=>[item.ref,item.description]),...(record.quotations||[]).map(quote=>quote.reference)].filter(Boolean).join(' ')};
}
module.exports={supplierCaseSummary,assignedRecords,passwordDigest,verifyPassword,supplierStage};

