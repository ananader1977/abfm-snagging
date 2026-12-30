'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {approvedRate,synchronizeBoqPrices}=require('../boq-pricing');
test('master ABFM price replaces stale BOQ rate and stored Rahati client total, preserving actual and non-BOQ',()=>{
 const state={catalog:[{ref:'Existing BOQ - 47',rate:23,budget:15}],cases:[{id:'SG-1',step:11,snags:[{ref:'Existing BOQ - 47',qty:2,rate:15},{ref:'NBOQ-1',qty:1,rate:55}],bids:[{supplier:'Rahati Bayti',rates:[15,30],total:60,customerRates:[15,55],customerTotal:85}]}]};
 const r=synchronizeBoqPrices(state),c=state.cases[0];assert.equal(r.itemCount,1);assert.equal(r.bidCount,1);assert.equal(c.snags[0].rate,23);assert.equal(c.bids[0].rates[0],15);assert.equal(c.bids[0].customerRates[1],55);assert.equal(c.bids[0].customerTotal,101);assert.equal(synchronizeBoqPrices(state).caseIds.length,0);
});
test('missing or duplicate master reference does not guess a price',()=>{const line={ref:'Existing BOQ - 47',rate:15};assert.equal(approvedRate(line,[]),null);assert.equal(approvedRate(line,[{ref:line.ref,rate:23},{ref:line.ref,rate:24}]),null);});
test('only specified Rahati case and painting item retain client rate 20.70, actual and catalog remain unchanged',()=>{
 const line={ref:'Existing BOQ - 47',description:'Supply and apply wall painting (warehouse & office) using Jotun Luxury Emulsion',qty:120,rate:15};
 const snags=Array.from({length:14},()=>({...line}));
 const bid={supplier:'Rahati Bayti',rates:Array(14).fill(13.5),total:22680,customerRates:Array(14).fill(15),customerTotal:25200};
 const state={catalog:[{ref:line.ref,rate:15}],cases:[{id:'SG-76A3C500',step:4,snags,bids:[bid]},{id:'SG-other',step:4,snags:structuredClone(snags),bids:[structuredClone(bid)]}]};
 const result=synchronizeBoqPrices(state);
 assert.deepEqual(result.caseIds,['SG-76A3C500']);
 assert.equal(bid.customerRates[12],20.7);assert.equal(bid.customerRates[11],15);assert.equal(bid.customerRates[13],15);
 assert.equal(bid.rates[12],13.5);assert.equal(bid.total,22680);assert.equal(bid.customerTotal,25884);
 assert.equal(snags[12].rate,15);assert.equal(state.catalog[0].rate,15);
 assert.equal(state.cases[1].bids[0].customerTotal,25200);
 assert.equal(require('../financial-summary').financialSummary(state)[0].client,25884);
 assert.deepEqual(synchronizeBoqPrices(state).caseIds,[]);
});
