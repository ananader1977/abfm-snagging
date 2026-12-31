'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {assignedRecords,supplierStage}=require('../central-accounts');
const {applySupplierAction,supplierNoticeTarget,reviewBoqCorrection}=require('../supplier-workflow');
const rahati={role:'rahati',supplier:'Rahati Bayti'};
const client={role:'client'};
const example=()=>({id:'SG-1',step:3,rfq:{instructions:'Visit site'},bids:[],history:[],
  snags:[{ref:'ABFM-1',qty:2,budget:75,rate:121,profit:76}]});
test('only assigned supplier can submit once with approved ABFM BOQ client prices',()=>{
  const c=example();
  assert.equal(supplierNoticeTarget(c),199.83);
  const [view]=assignedRecords({cases:[c]},rahati);
  assert.equal(view.items[0].vendorBudget,75);
  assert.equal(assignedRecords({cases:[c],catalog:[{ref:'ABFM-1',budget:84}]},rahati)[0].items[0].vendorBudget,84);
  assert.equal(assignedRecords({cases:[c],catalog:[]},rahati)[0].items[0].vendorBudget,null);
  assert.equal(view.items[0].rate,121);
  assert.equal(view.items[0].profit,undefined);
  assert.throws(()=>applySupplierAction(c,client,{action:'quote',rates:[70],reference:'RB-1'}),e=>e.status===403);
  applySupplierAction(c,rahati,{action:'quote',rates:[120],reference:'RB-1',manualAttachment:{name:'quote.pdf',mime:'application/pdf',data:'data:application/pdf;base64,JVBERi0xLjQK'}});
  assert.equal(c.bids[0].total,240);
  assert.equal(c.bids[0].customerTotal,242);
  assert.equal(c.bids[0].actualDocumentTotal,240);
  assert.deepEqual(c.bids[0].customerRates,[121]);
  assert.equal(c.snags[0].rate,121);
  assert.equal(supplierStage(rahati,c),'quotation-submitted');
  assert.throws(()=>applySupplierAction(c,rahati,{action:'quote',rates:[70],reference:'RB-1'}),e=>e.status===403);
});
test('reinspection draft and signatures require award; completed cases remain visible',()=>{
  const c=example();
  c.award='Rahati Bayti';c.step=9;
  const data={reference:'WCR-1',signer:'Supplier inspector',remarks:'Done',
    lines:[{after:'data:image/png;base64,YWJj',work:'Repaired'}]};
  applySupplierAction(c,rahati,{action:'wcr-draft',...data});
  assert.equal(c.step,9);
  assert.equal(c.wcrDraft.lines[0].work,'Repaired');
  applySupplierAction(c,rahati,{action:'wcr-submit',...data,lines:[{work:'Repaired',after:null}]});
  assert.equal(c.step,10);
  assert.equal(c.supplierWcr.signature.name,'Supplier inspector');
  assert.equal(supplierStage(rahati,c),'engineer-review');
  c.step=11;
  assert.equal(supplierStage(rahati,c),'completed');
  assert.throws(()=>applySupplierAction(c,rahati,{action:'wcr-submit',...data}),e=>e.status===403);
});


test('contractor remarks persist on draft and submitted quotation; old replacement action disabled',()=>{
 const c=example();
 const body={reference:'RB-REMARKS',rates:[70],customerRates:[null],contractorRemarks:[' Check BOQ reference '],manualAttachment:{name:'quote.pdf',mime:'application/pdf',data:'data:application/pdf;base64,JVBERi0xLjQK'}};
 assert.throws(()=>applySupplierAction(c,rahati,{action:'propose-boq-correction'}),e=>e.status===403);
 applySupplierAction(c,rahati,{...body,action:'quote-draft'});
 assert.equal(c.rahatiQuoteDraft.lines[0].contractorRemark,'Check BOQ reference');
 assert.throws(()=>applySupplierAction(c,rahati,{...body,action:'quote',contractorRemarks:[]}),e=>e.status===400);
 applySupplierAction(c,rahati,{...body,action:'quote'});
 assert.deepEqual(c.bids[0].contractorRemarks,['Check BOQ reference']);
 assert.equal(c.snags[0].ref,'ABFM-1');assert.equal(c.bids[0].total,140);
 assert.deepEqual(assignedRecords({cases:[c]},rahati)[0].quotations[0].contractorRemarks,['Check BOQ reference']);
});

test('Rahati actual uses non-BOQ actual cost while client uses proposed client price',()=>{
 const c=example();c.snags.push({ref:'NBOQ-001',source:'Non-BOQ',qty:3,rate:500},{ref:'NBOQ-002',source:'Non-BOQ',qty:1,rate:100});
 applySupplierAction(c,rahati,{action:'quote',reference:'RB-MIX',rates:[70,20,10],customerRates:[999,30,0],manualAttachment:{name:'quote.pdf',mime:'application/pdf',data:'data:application/pdf;base64,JVBERi0xLjQK'}});
 assert.deepEqual(c.bids[0].customerRates,[121,30,0]);assert.equal(c.bids[0].total,210);assert.equal(c.bids[0].actualDocumentTotal,210);assert.equal(c.bids[0].customerTotal,332);assert.equal(c.snags[0].rate,121);
});

test('RFQ scope edit saves qty and unit centrally, retains draft rates, and preserves older quote amounts',()=>{
 const c=example();
 c.snags=[{ref:'NBOQ-019',source:'Non-BOQ',description:'Kitchen cabinet to replace',qty:5,unit:'LM',before:'photo',rate:null}];
 const prior={supplier:'Rahati Bayti',reference:'RB-1',rates:[200],customerRates:[250],total:1000,customerTotal:1250};
 c.bids=[prior];c.quoteResubmissionRequested=true;
 const payload={action:'quote-draft',reference:'RB-1',rates:[200],customerRates:[250],scopeChanges:[{index:0,ref:'NBOQ-019',qty:2,unit:'NO'}]};
 applySupplierAction(c,rahati,payload);
 assert.equal(c.step,3);assert.equal(c.snags[0].qty,2);assert.equal(c.snags[0].unit,'NO');assert.equal(c.snags[0].before,'photo');
 assert.equal(c.bids[0].total,1000);assert.equal(c.bids[0].customerTotal,1250);assert.deepEqual(c.bids[0].scope,[{ref:'NBOQ-019',qty:5,unit:'LM'}]);
 assert.equal(c.rahatiQuoteDraft.lines[0].rate,200);assert.equal(c.rahatiQuoteDraft.lines[0].customerRate,250);
 assert.equal(c.rahatiQuoteDraft.lines[0].qty,2);
 assert.match(c.history[0].event,/5 LM → 2 NO/);
 assert.equal(assignedRecords({cases:[c]},rahati)[0].items[0].qty,2);
 applySupplierAction(c,rahati,{...payload,action:'quote',scopeChanges:[],manualAttachment:{name:'quote.pdf',mime:'application/pdf',data:'data:application/pdf;base64,JVBERi0xLjQK'}});
 assert.equal(c.step,4);assert.equal(c.bids[1].total,400);assert.equal(c.bids[1].customerTotal,500);assert.equal(c.bids[0].total,1000);
 assert.equal(c.rahatiQuoteDraft,undefined);assert.equal(c.quoteResubmissionRequested,undefined);
});
test('RFQ scope edits reject invalid or stale rows, unrelated fields, unauthorized accounts and later stages',()=>{
 const c=example();c.snags[0].unit='LM';
 const data={action:'quote-draft',rates:[100],customerRates:[null],scopeChanges:[{index:0,ref:'ABFM-1',qty:3,unit:'NO'}]};
 for(const change of [{qty:0},{qty:-1},{qty:Infinity},{unit:' '},{ref:'OTHER'},{rate:50},{index:8}]){
   const snapshot=structuredClone(c);
   assert.throws(()=>applySupplierAction(c,rahati,{...data,scopeChanges:[{...data.scopeChanges[0],...change}]}),e=>e.status===400);
   assert.deepEqual(c,snapshot);
 }
 assert.throws(()=>applySupplierAction(c,client,data),e=>e.status===403);
 assert.throws(()=>applySupplierAction(c,rahati,{...data,rates:[]}),e=>e.status===400);
 assert.equal(c.snags[0].qty,2);
 c.step=4;c.quoteResubmissionRequested=true;
 assert.throws(()=>applySupplierAction(c,rahati,data),e=>e.status===403);
 assert.equal(c.snags[0].unit,'LM');
});

test('supplier can reuse only its saved draft file on packed saves without hydrating existing media',()=>{
 const c=example();
 const stored={name:'quote.pdf',mime:'application/pdf',data:{$snaggingAttachment:'a'.repeat(64)}};
 c.rahatiQuoteDraft={manualAttachment:stored};
 const body={action:'quote-draft',reference:'RB-1',rates:[100],customerRates:[null],reuseDraftAttachment:true,manualAttachment:null};
 assert.throws(()=>applySupplierAction(c,rahati,{...body,manualAttachment:{data:{$snaggingAttachment:'b'.repeat(64)}}}),e=>e.status===400);
 applySupplierAction(c,rahati,body);
 assert.deepEqual(c.rahatiQuoteDraft.manualAttachment,stored);
 applySupplierAction(c,rahati,{...body,action:'quote'});
 assert.deepEqual(c.bids[0].manualAttachment,stored);
 assert.equal(c.bids[0].total,200);
 const missing=example();
 assert.throws(()=>applySupplierAction(missing,rahati,body),e=>e.status===400);
});

test('Non-BOQ client price overrides below or above suggested markup and zero can be saved and submitted',()=>{
 const c=example();
 c.snags.push({ref:'NBOQ-001',source:'Non-BOQ',qty:2},{ref:'NBOQ-002',source:'Non-BOQ',qty:1},{ref:'NBOQ-003',source:'Non-BOQ',qty:1});
 const payload={reference:'RB-OVERRIDE',rates:[70,100,100,100],customerRates:[null,110,160,0]};
 applySupplierAction(c,rahati,{...payload,action:'quote-draft'});
 assert.deepEqual(c.rahatiQuoteDraft.lines.map(line=>line.customerRate),[null,110,160,0]);
 const saved=assignedRecords({cases:[c]},rahati)[0].quoteDraft;
 assert.deepEqual(saved.lines.map(line=>line.customerRate),[null,110,160,0]);
 applySupplierAction(c,rahati,{...payload,action:'quote',manualAttachment:{name:'quote.pdf',mime:'application/pdf',data:'data:application/pdf;base64,JVBERi0xLjQK'}});
 assert.deepEqual(c.bids[0].customerRates,[121,110,160,0]);
 assert.equal(c.bids[0].customerTotal,622);
 assert.equal(c.bids[0].total,540);
});
