'use strict';
// One row per submitted Rahati quotation, including historical revisions.
// Portfolio totals use only one quotation per case (awarded Rahati bid, otherwise latest Rahati bid).
function financialSummary(state){
 const rows=[];
 const finite=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
 for(const c of state.cases||[]){
   // Only cases currently at Quote Received or a later workflow stage qualify.
   if(!Number.isInteger(c.step)||c.step<4||c.step>11)continue;
   const bids=c.bids||[],snags=c.snags||[];
   const selected=Number.isInteger(c.awardedBid)&&bids[c.awardedBid]?c.awardedBid:bids.findLastIndex(b=>b.supplier==='Rahati Bayti');
   for(const [i,bid] of bids.entries()){
     if(bid.supplier!=='Rahati Bayti')continue;
     const actual=finite(bid.total)?Math.round(bid.total*100):null;
     // Historical customerTotal may have been generated under a superseded pricing rule.
     // Recalculate from the same current case BOQ prices used by the quotation renderer.
     const valid=snags.length>0&&bid.rates?.length===snags.length&&snags.every((s,j)=>finite(s.qty)&&finite(bid.rates[j])&&finite(s.source==='Non-BOQ'||String(s.ref||'').startsWith('NBOQ-')?bid.customerRates?.[j]:s.rate));
     const client=valid?snags.reduce((sum,s,j)=>sum+Math.round((s.source==='Non-BOQ'||String(s.ref||'').startsWith('NBOQ-')?bid.customerRates[j]:s.rate)*s.qty*100),0):null;
     const aligned=valid&&actual!==null&&snags.reduce((sum,s,j)=>sum+Math.round(bid.rates[j]*s.qty*100),0)===actual;
     const profit=aligned?client-actual:null;
     rows.push({caseId:c.id,reference:bid.reference||'',version:i+1,tenantName:c.tenantName||'',building:c.building||'',site:c.site||'',step:c.step,current:i===selected,actual:actual===null?null:actual/100,client:aligned?client/100:null,profit:profit===null?null:profit/100,margin:profit!==null&&client!==0?profit/client:null});
   }
 }
 return rows;
}
module.exports={financialSummary};
