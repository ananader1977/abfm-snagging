'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {approvedRate,synchronizeBoqPrices}=require('../boq-pricing');
test('master ABFM price replaces stale BOQ rate and stored Rahati client total, preserving actual and non-BOQ',()=>{
 const state={catalog:[{ref:'Existing BOQ - 47',rate:23,budget:15}],cases:[{id:'SG-1',step:11,snags:[{ref:'Existing BOQ - 47',qty:2,rate:15},{ref:'NBOQ-1',qty:1,rate:55}],bids:[{supplier:'Rahati Bayti',rates:[15,30],total:60,customerRates:[15,55],customerTotal:85}]}]};
 const r=synchronizeBoqPrices(state),c=state.cases[0];assert.equal(r.itemCount,1);assert.equal(r.bidCount,1);assert.equal(c.snags[0].rate,23);assert.equal(c.bids[0].rates[0],15);assert.equal(c.bids[0].customerRates[1],55);assert.equal(c.bids[0].customerTotal,101);assert.equal(synchronizeBoqPrices(state).caseIds.length,0);
});
test('missing or duplicate master reference does not guess a price',()=>{const line={ref:'Existing BOQ - 47',rate:15};assert.equal(approvedRate(line,[]),null);assert.equal(approvedRate(line,[{ref:line.ref,rate:23},{ref:line.ref,rate:24}]),null);});
