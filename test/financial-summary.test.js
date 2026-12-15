'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {financialSummary}=require('../financial-summary');
test('calculates pre-VAT profits and gross margin, excludes revisions from current totals',()=>{
 const c={id:'SG-1',step:11,tenantName:'Tenant',building:'Building',site:'Unit',awardedBid:1,snags:[{ref:'Signed BOQ - 1',qty:2,rate:120},{ref:'NBOQ-1',source:'Non-BOQ',qty:1,rate:999}],bids:[{supplier:'Rahati Bayti',reference:'R1',rates:[80,10],customerRates:[80,20],total:170},{supplier:'Rahati Bayti',reference:'R2',rates:[100,30],customerRates:[100,40],total:230,customerTotal:999}]};
 const rows=financialSummary({cases:[c]});assert.equal(rows.length,1);assert.equal(rows[0].reference,'R2');assert.equal(rows[0].current,true);assert.equal(rows[0].actual,230);assert.equal(rows[0].client,280);assert.equal(rows[0].profit,50);assert.equal(rows[0].margin,50/280);
 c.bids[1].rates=[100];assert.equal(financialSummary({cases:[c]})[0].profit,null);
});
test('zero selling price has no defined margin and non-Rahati award is not counted',()=>{
 const c={id:'SG-2',step:5,awardedBid:1,snags:[{ref:'NBOQ-1',source:'Non-BOQ',qty:1}],bids:[{supplier:'Rahati Bayti',rates:[5],customerRates:[0],total:5},{supplier:'Guardian'}]};
 assert.equal(financialSummary({cases:[c]}).length,0);
 delete c.awardedBid;const [r]=financialSummary({cases:[c]});assert.equal(r.current,true);assert.equal(r.profit,-5);assert.equal(r.margin,null);
});

test('financial summary includes received quotations from stage 4 through closure only',()=>{
 const base={snags:[{ref:'Signed BOQ - 1',qty:1,rate:116}],bids:[{supplier:'Rahati Bayti',reference:'RB-1',rates:[100],customerRates:[116],total:100}]};
 const cases=Array.from({length:12},(_,step)=>({...base,id:'SG-'+step,step}));
 cases.push({...base,id:'draft-only',step:4,bids:[],rahatiQuoteDraft:{reference:'DRAFT'}});
 cases.push({...base,id:'invalid-stage',step:12});
 const rows=financialSummary({cases});assert.equal(rows.length,8);assert.equal(rows.map(r=>r.step).join(','),'4,5,6,7,8,9,10,11');assert.equal(rows.reduce((s,r)=>s+r.actual,0),800);
});

test('latest submitted revision is selected until an award is selected, then the awarded revision wins',()=>{
 const c={id:'SG-3',step:4,snags:[{ref:'Signed BOQ - 1',qty:1,rate:116}],bids:[{supplier:'Rahati Bayti',reference:'RB-OLD',rates:[90],total:90},{supplier:'Rahati Bayti',reference:'RB-NEW',rates:[100],total:100}],rahatiQuoteDraft:{reference:'RB-DRAFT'}};
 let rows=financialSummary({cases:[c]});assert.equal(rows.length,1);assert.equal(rows[0].reference,'RB-NEW');assert.equal(rows[0].approved,false);
 c.awardedBid=0;c.step=6;rows=financialSummary({cases:[c]});assert.equal(rows.length,1);assert.equal(rows[0].reference,'RB-OLD');assert.equal(rows[0].approved,true);
 delete c.awardedBid;c.step=4;assert.equal(financialSummary({cases:[c]})[0].reference,'RB-NEW');
});
