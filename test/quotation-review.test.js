'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
// Execute the actual review-rendering fragment with minimal UI stubs, not a second implementation.
const source=readFileSync(require.resolve('../public/app.js'),'utf8');
const from=source.indexOf('      // Submissions are appended in chronological order; review the newest by default.');
const to=source.indexOf('    }else{',from);
assert.ok(from>=0&&to>from,'review renderer must be present');
const fragment=source.slice(from,to);
function renderReview(bids){
 const sandbox={c:{bids},panel:'',e:String,form:(id,html)=>html,receivedQuoteDetails:(c,bid)=>'actual:'+bid.total,button:()=>'',optionalField:()=>''};
 vm.runInNewContext(fragment,sandbox);
 return sandbox.panel;
}
test('quotation review defaults to the newest submission and its details, preserving prior versions',()=>{
 const bids=[{supplier:'Rahati Bayti',reference:'RB-Q1',total:550400.50},{supplier:'Rahati Bayti',reference:'RB-Q1',total:500000},{supplier:'Rahati Bayti',reference:'RB-Q1',total:319817.50}];
 const saved=structuredClone(bids),html=renderReview(bids);
 assert.match(html,/<option value="0">Rahati Bayti · RB-Q1 · Submission 1<\/option>/);
 assert.match(html,/<option value="1">Rahati Bayti · RB-Q1 · Submission 2<\/option>/);
 assert.match(html,/<option value="2" selected>Rahati Bayti · RB-Q1 · Submission 3<\/option>/);
 assert.match(html,/id="receivedQuoteDetails">actual:319817.5<\/div>/);
 assert.equal((html.match(/ selected/g)||[]).length,1);
 assert.doesNotMatch(html,/actual:550400/);
 assert.deepEqual(bids,saved);
});
test('one submission remains selected and latest submission works across suppliers',()=>{
 assert.match(renderReview([{supplier:'Guardian',reference:'G1',total:90}]),/<option value="0" selected>Guardian · G1/);
 const html=renderReview([{supplier:'Guardian',reference:'G1',total:90},{supplier:'Rahati Bayti',reference:'R1',total:80}]);
 assert.match(html,/<option value="1" selected>Rahati Bayti · R1/);
 assert.match(html,/actual:80/);
});
