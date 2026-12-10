'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {assignedRecords,supplierStage}=require('../central-accounts');
const {applySupplierAction,supplierNoticeTarget,reviewBoqCorrection}=require('../supplier-workflow');
const rahati={role:'rahati',supplier:'Rahati Bayti'};
const client={role:'client'};
const example=()=>({id:'SG-1',step:3,rfq:{instructions:'Visit site'},bids:[],history:[],
  snags:[{ref:'ABFM-1',qty:2,budget:75,rate:121,profit:76}]});
test('only assigned supplier can submit once at the ABFM BOQ client price even below the uplift target',()=>{
  const c=example();
  assert.equal(supplierNoticeTarget(c),208.62);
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

test('BOQ proposal preserves original until authorized approval; final quotation uses replacement only',()=>{
 const c=example(),catalog=[{ref:'B',description:'Replacement',unit:'No',rate:200,budget:100}];
 applySupplierAction(c,rahati,{action:'propose-boq-correction',index:0,ref:'B',qty:3,actualRate:90,reason:'Wrong original item'},new Date(),catalog);
 assert.equal(c.snags[0].ref,'ABFM-1');assert.equal(c.boqCorrection.status,'pending');
 assert.throws(()=>applySupplierAction(c,rahati,{action:'quote'}),e=>e.status===409);
 assert.throws(()=>reviewBoqCorrection(c,rahati,{decision:'approve'},catalog),e=>e.status===403);
 reviewBoqCorrection(c,{role:'operations',username:'ops'},{decision:'approve'},catalog);
 assert.equal(c.snags[0].ref,'B');assert.equal(c.snags[0].rate,200);assert.equal(c.snags[0].budget,100);assert.equal(c.snags[0].qty,3);
 assert.equal(c.boqCorrectionHistory[0].original.ref,'ABFM-1');assert.equal(c.boqCorrection,undefined);
 applySupplierAction(c,rahati,{action:'quote',reference:'RB-2',rates:[90],manualAttachment:{name:'quote.pdf',mime:'application/pdf',data:'data:application/pdf;base64,JVBERi0xLjQK'}},new Date(),catalog);
 assert.equal(c.bids[0].total,270);assert.equal(c.snags.length,1);
});
test('rejected BOQ proposal retains original and permits a fresh proposal',()=>{
 const c=example(),catalog=[{ref:'B',description:'Replacement',unit:'No',rate:200,budget:100}];
 const body={action:'propose-boq-correction',index:0,ref:'B',qty:3,actualRate:90,reason:'Wrong original item'};
 applySupplierAction(c,rahati,body,new Date(),catalog);
 reviewBoqCorrection(c,{role:'abfm'},{decision:'reject'},catalog);
 assert.equal(c.snags[0].ref,'ABFM-1');assert.equal(c.boqCorrectionHistory[0].status,'rejected');
 applySupplierAction(c,rahati,body,new Date(),catalog);assert.equal(c.boqCorrection.status,'pending');
});
