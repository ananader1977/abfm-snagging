'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {configuredCapacityBytes,storageStatus,createDatabaseStorageMonitor}=require('../database-storage-status');

test('database space uses verified capacity, live bytes and early upgrade thresholds',()=>{
  assert.equal(configuredCapacityBytes(),15_000_000_000);
  assert.equal(configuredCapacityBytes('25'),25_000_000_000);
  assert.throws(()=>configuredCapacityBytes(''));
  assert.throws(()=>configuredCapacityBytes('wrong'));
  const r=storageStatus(3_250_000_000,15_000_000_000);
  assert.equal(r.usedBytes,3_250_000_000);
  assert.equal(r.estimatedAvailableBytes,11_750_000_000);
  assert.equal(r.totalBytes,15_000_000_000);
  assert.equal(r.level,'normal');
  assert.equal(r.availableIsEstimate,true);
  assert.equal(storageStatus(10_500_000_000,r.totalBytes).level,'warning');
  assert.equal(storageStatus(12_750_000_000,r.totalBytes).level,'critical');
  const full=storageStatus(16_000_000_000,r.totalBytes);
  assert.equal(full.estimatedAvailableBytes,0);
  assert.ok(full.percentUsed>100);
  assert.throws(()=>storageStatus(NaN,r.totalBytes));
});

test('read-only database size query is cached, coalesces requests, and retries failures',async()=>{
  let ms=1_700_000_000_000,calls=0,bytes='2000000000',fail=false;
  const pool={query:async sql=>{calls++;assert.equal(sql,'SELECT pg_database_size(current_database())::bigint AS used_bytes');if(fail)throw Error('unavailable');return {rows:[{used_bytes:bytes}]};}};
  const read=createDatabaseStorageMonitor(pool,{now:()=>ms,capacityGB:'15'});
  const [a,b]=await Promise.all([read(),read()]);
  assert.equal(calls,1);assert.deepEqual(a,b);assert.equal(a.usedBytes,2_000_000_000);
  ms+=50_000;bytes='2500000000';assert.equal((await read()).usedBytes,a.usedBytes);
  ms+=11_000;assert.equal((await read()).usedBytes,2_500_000_000);assert.equal(calls,2);
  ms+=61_000;fail=true;await assert.rejects(read,/unavailable/);
  fail=false;assert.equal((await read()).usedBytes,2_500_000_000);assert.equal(calls,4);
});
