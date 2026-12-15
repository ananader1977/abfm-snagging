'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {financialSummary}=require('../financial-summary');
test('calculates pre-VAT profits and gross margin, excludes revisions from current totals',()=>{
 const c={id:'SG-1',step:11,tenantName:'Tenant',building:'Building',site:'Unit',awardedBid:1,snags:[{ref:'Signed BOQ - 1',qty:2,rate:120},{ref:'NBOQ-1',source:'Non-BOQ',qty:1,rate:999}],bids:[{supplier:'Rahati Bayti',reference:'R1',rates:[80,10],customerRates:[80,20],total:170},{supplier:'Rahati Bayti',reference:'R2',rates:[100,30],customerRates:[100,40],total:230,customerTotal:999}]};
 const rows=financialSummary({cases:[c]});assert.equal(rows.length,2);assert.equal(rows[0].current,false);assert.equal(rows[1].current,true);assert.equal(rows[1].actual,230);assert.equal(rows[1].client,280);assert.equal(rows[1].profit,50);assert.equal(rows[1].margin,50/280);
 c.bids[1].rates=[100];assert.equal(financialSummary({cases:[c]})[1].profit,null);
});
test('zero selling price has no defined margin and non-Rahati award is not counted',()=>{
 const c={id:'SG-2',step:5,awardedBid:1,snags:[{ref:'NBOQ-1',source:'Non-BOQ',qty:1}],bids:[{supplier:'Rahati Bayti',rates:[5],customerRates:[0],total:5},{supplier:'Guardian'}]};
 const [r]=financialSummary({cases:[c]});assert.equal(r.current,false);assert.equal(r.profit,-5);assert.equal(r.margin,null);
});
