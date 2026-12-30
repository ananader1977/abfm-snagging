'use strict';
const nonBoq=line=>line.source==='Non-BOQ'||String(line.ref||'').startsWith('NBOQ-');
const valid=v=>Number.isFinite(v)&&v>=0;
function approvedRate(line,catalog){
 if(nonBoq(line))return line.rate;
 if(catalog==null)return line.rate;
 const matches=catalog.filter(x=>x.ref===line.ref);
 return matches.length===1&&valid(matches[0].rate)?matches[0].rate:null;
}
// Explicit case-specific client quotation exception approved for item 13.
function rahatiClientBoqRate(line,catalog,caseId,index){
 if(caseId==='SG-76A3C500'&&index===12&&line.ref==='Existing BOQ - 47'&&!nonBoq(line)&&/supply and apply wall painting/i.test(line.description||''))return 20.70;
 return approvedRate(line,catalog);
}
function synchronizeBoqPrices(state){
 const result={itemCount:0,bidCount:0,caseIds:[],unmatchedRefs:[]};
 if(!Array.isArray(state.catalog)||!state.catalog.length)return result;
 const unmatched=new Set(),affected=new Set();
 for(const c of state.cases||[]){
  const lines=c.snags||[];let changed=false;
  for(const line of lines){
   if(nonBoq(line))continue;
   const rate=approvedRate(line,state.catalog);
   if(rate===null){unmatched.add(line.ref);continue;}
   if(line.rate!==rate){line.rate=rate;result.itemCount++;changed=true;}
  }
  for(const bid of c.bids||[]){
   if(bid.supplier!=='Rahati Bayti'||!Array.isArray(bid.rates)||bid.rates.length!==lines.length||!lines.length)continue;
   // Do not rewrite historical revisions whose quantities no longer reconcile.
   const actual=lines.reduce((s,l,i)=>s+Math.round(bid.rates[i]*l.qty*100),0);
   if(!valid(bid.total)||actual!==Math.round(bid.total*100))continue;
   const rates=lines.map((l,i)=>nonBoq(l)?bid.customerRates?.[i]:rahatiClientBoqRate(l,state.catalog,c.id,i));
   if(!rates.every(valid))continue;
   const customerTotal=lines.reduce((s,l,i)=>s+Math.round(rates[i]*l.qty*100),0)/100;
   if(JSON.stringify(bid.customerRates)!==JSON.stringify(rates)||bid.customerTotal!==customerTotal){
    bid.customerRates=rates;bid.customerTotal=customerTotal;result.bidCount++;changed=true;
   }
  }
  if(changed)affected.add(c.id);
 }
 result.caseIds=[...affected];result.unmatchedRefs=[...unmatched];return result;
}
module.exports={approvedRate,rahatiClientBoqRate,synchronizeBoqPrices};

