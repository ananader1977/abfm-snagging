'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs');
const {financialSummary}=require('../financial-summary');
const {synchronizeBoqPrices}=require('../boq-pricing');
const app=readFileSync(require.resolve('../public/app.js'),'utf8');
const supplier=readFileSync(require.resolve('../public/supplier.js'),'utf8');
const excerpt=(source,start,end)=>{
 const a=source.indexOf(start),b=source.indexOf(end,a+start.length);
 assert.ok(a>=0&&b>a,'missing source: '+start);
 return source.slice(a,b);
};
function harness(catalog){
 const context=vm.createContext({catalog,activeBoq:()=>catalog,amount:(rate,qty)=>Math.round(rate*qty*100)/100,cents:v=>Math.round(v*100),total:()=>{throw Error('Do not use inspection rates for a Rahati summary');},quotationFields:()=>({reference:'ABFM-Q'})});
 vm.runInContext(excerpt(app,'function approvedClientBoqRate','function quotationAllowed')+excerpt(app,'function suggestedClientPrice','function rahatiBudgetNotice')+excerpt(app,'function quotationSummaryData','function rahatiQuoteTotals'),context);
 return context;
}
test('manual, saved and explicit zero client rates cannot be overwritten by automatic uplift',()=>{
 const h=harness([]);
 const input={value:'',dataset:{}};
 h.suggestClientRate(input,100);assert.equal(input.value,'130.00');
 h.suggestClientRate(input,1.01);assert.equal(input.value,'1.32');
 h.suggestClientRate(input,3);assert.equal(input.value,'3.90');
 h.suggestClientRate(input,360);assert.equal(input.value,'468.00');
 input.value='890';h.markClientRateManual(input);h.suggestClientRate(input,400);assert.equal(input.value,'890');
 input.value='';h.markClientRateManual(input);h.suggestClientRate(input,400);assert.equal(input.value,'');
 h.retainClientRate(input,0);h.suggestClientRate(input,600);assert.equal(Number(input.value),0);
 h.retainClientRate(input,195);h.suggestClientRate(input,275);assert.equal(Number(input.value),195);
});
test('supplier resubmission loads the aligned previous rates and manual prices before suggesting',()=>{
 const h=harness([]);
 const record={items:[{ref:'NBOQ-001',qty:2},{ref:'NBOQ-002',qty:1}],quotations:[{reference:'R1',rates:[360,20],customerRates:[890,0],total:740,contractorRemarks:['discount',''],template:'standard'}]};
 const elements=Object.fromEntries(['reference','template','rate0','rate1','contractorRemark0','contractorRemark1','customerRate0','customerRate1'].map(k=>[k,{value:'',dataset:{}}]));
 h.record=record;h.quote={elements};
 vm.runInContext(excerpt(supplier,'      const draft=record.quoteDraft;','      if(draft){'),h);
 assert.equal(Number(elements.rate0.value),360);assert.equal(Number(elements.rate1.value),20);
 assert.equal(Number(elements.customerRate0.value),890);assert.equal(Number(elements.customerRate1.value),0);
 h.suggestClientRate(elements.customerRate0,700);h.suggestClientRate(elements.customerRate1,700);
 assert.equal(Number(elements.customerRate0.value),890);assert.equal(Number(elements.customerRate1.value),0);
 assert.equal(elements.reference.value,'R1');assert.equal(elements.contractorRemark0.value,'discount');
});
test('client quotation, financial report and selected Excel summary use identical saved rates',()=>{
 const catalog=[{ref:'BOQ-1',rate:15}];
 const h=harness(catalog);
 const snags=[{ref:'BOQ-1',qty:120,rate:15},{ref:'NBOQ-1',qty:2,rate:null},{ref:'NBOQ-2',qty:1,rate:null}];
 const old={supplier:'Rahati Bayti',reference:'Q',rates:[13.5,350,10],customerRates:[15,850,20],total:2330,customerTotal:3520};
 const latest={supplier:'Rahati Bayti',reference:'Q',rates:[13.5,360,10],customerRates:[15,890,0],total:2350,customerTotal:3580};
 const c={id:'SG-SYNTHETIC',step:4,snags,bids:[old,latest]};
 assert.equal(h.quotationScopeAligned(snags,latest),true);
 const before=JSON.stringify(latest);
 const state={catalog,cases:[c]};synchronizeBoqPrices(state);
 assert.equal(JSON.stringify(latest),before);
 assert.equal(h.budgetUplift(c,latest).selling/100,3580);
 assert.equal(financialSummary(state)[0].client,3580);
 assert.equal(h.quotationSummaryData(c,latest).lines[2][8],3580);
 assert.equal(h.quotationSummaryData(c,old).lines[2][8],3520);
 assert.equal(h.quotationSummaryData(c,latest).lines[2][7],2350);
 c.awardedBid=0;c.step=5;
 assert.equal(h.currentRahatiBid(c),old);assert.equal(financialSummary(state)[0].client,3520);
 c.snags[0].qty=121;
 assert.equal(h.quotationScopeAligned(snags,latest),false);
 assert.equal(h.budgetUplift(c,latest),null);assert.equal(h.quotationSummaryData(c,latest),null);
 assert.equal(financialSummary(state)[0].client,null);
});

test('unit-only RFQ edits cannot make older quote appear aligned with current scope',()=>{
 const h=harness([]);
 const snags=[{ref:'NBOQ-1',source:'Non-BOQ',qty:2,unit:'NO'}];
 const bid={supplier:'Rahati Bayti',rates:[100],customerRates:[125],total:200,scope:[{ref:'NBOQ-1',qty:2,unit:'LM'}]};
 assert.equal(h.quotationScopeAligned(snags,bid),false);
 assert.equal(financialSummary({catalog:[],cases:[{id:'SG-1',step:4,snags,bids:[bid]}]})[0].client,null);
});
