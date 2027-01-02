'use strict';

const BYTES_PER_GB=1_000_000_000;
// Render's current production disk allocation was verified as 15 GB.
// If the disk is upgraded, set DATABASE_STORAGE_GB to the new allocation.
function configuredCapacityBytes(value=15){
  const gb=Number(value);
  if(!Number.isSafeInteger(gb)||gb<=0||!Number.isSafeInteger(gb*BYTES_PER_GB))throw Error('Invalid database storage capacity.');
  return gb*BYTES_PER_GB;
}
function storageStatus(usedBytes,totalBytes,checkedAt=new Date().toISOString()){
  if(!Number.isSafeInteger(usedBytes)||usedBytes<0||!Number.isSafeInteger(totalBytes)||totalBytes<=0)throw Error('Invalid storage measurement.');
  const percentUsed=usedBytes/totalBytes*100;
  return {
    usedBytes,totalBytes,estimatedAvailableBytes:Math.max(0,totalBytes-usedBytes),percentUsed,
    level:percentUsed>=85?'critical':percentUsed>=70?'warning':'normal',
    checkedAt,source:'postgres-database-size',availableIsEstimate:true
  };
}
function createDatabaseStorageMonitor(pool,{capacityGB=15,cacheMs=60_000,now=Date.now}={}){
  let cached, pending;
  return async function readStatus(){
    if(cached&&now()-Date.parse(cached.checkedAt)<cacheMs)return cached;
    if(pending)return pending;
    pending=(async()=>{
      const totalBytes=configuredCapacityBytes(capacityGB);
      // PostgreSQL reports actual database file size, including tables, indexes and TOAST.
      // Physical volume consumption also includes WAL, other databases and overhead.
      const {rows:[row]}=await pool.query('SELECT pg_database_size(current_database())::bigint AS used_bytes');
      const result=storageStatus(Number(row?.used_bytes??NaN),totalBytes,new Date(now()).toISOString());
      cached=result;
      return result;
    })();
    try{return await pending;}finally{pending=null;}
  };
}
module.exports={configuredCapacityBytes,storageStatus,createDatabaseStorageMonitor};
