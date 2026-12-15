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
  assert.equal(supplierNoticeTarget(c),200);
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

test('Rahati documents use identical non-BOQ client prices and distinct approved BOQ rates',()=>{
 const c=example();c.snags.push({ref:'NBOQ-001',source:'Non-BOQ',qty:3,rate:500},{ref:'NBOQ-002',source:'Non-BOQ',qty:1,rate:100});
 applySupplierAction(c,rahati,{action:'quote',reference:'RB-MIX',rates:[70,20,10],customerRates:[999,30,0],manualAttachment:{name:'quote.pdf',mime:'application/pdf',data:'data:application/pdf;base64,JVBERi0xLjQK'}});
 assert.deepEqual(c.bids[0].customerRates,[121,30,0]);assert.equal(c.bids[0].total,210);assert.equal(c.bids[0].actualDocumentTotal,230);assert.equal(c.bids[0].customerTotal,332);assert.equal(c.snags[0].rate,121);
});
