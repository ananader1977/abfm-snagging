'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
let active=false;
module.exports=async function exportRfq(req,res,respondJson){
  if(req.method!=='POST'||req.headers['content-type']?.split(';')[0]!=='application/json'||['cross-site','same-site'].includes(req.headers['sec-fetch-site']))
    return respondJson(res,400,{error:'Open the RFQ preview to export this workbook.'});
  const chunks=[];
  let length=0;
  for await(const chunk of req){
    length+=chunk.length;
    if(length>32*1024*1024)return respondJson(res,413,{error:'This RFQ exceeds the compatibility export size limit. Use the standard Excel download.'});
    chunks.push(chunk);
  }
  if(active)return respondJson(res,429,{error:'Another compatibility workbook is being prepared. Please try again shortly.'});
  active=true;
  const child=spawn('python3',[path.join(__dirname,'rfq-xls.py')],{stdio:['pipe','pipe','ignore'],timeout:90000});
  const output=[];
  child.stdout.on('data',chunk=>output.push(chunk));
  child.stdin.on('error',()=>{});
  child.on('error',()=>{if(!res.headersSent)respondJson(res,503,{error:'Compatibility export is unavailable. Use the standard Excel download.'});});
  child.on('close',code=>{
    active=false;
    if(res.headersSent||res.destroyed)return;
    if(code!==0)return respondJson(res,422,{error:'Unable to convert this RFQ to Excel 97–2003. The standard Excel download is available.'});
    res.writeHead(200,{'Content-Type':'application/vnd.ms-excel','Content-Disposition':'attachment; filename="RFQ-Compatibility.xls"'});
    res.end(Buffer.concat(output));
  });
  child.stdin.end(Buffer.concat(chunks));
};