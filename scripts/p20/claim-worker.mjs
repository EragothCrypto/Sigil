import assert from 'node:assert/strict';
import {fixturePool,load} from '../p11/verify-watch-store.mjs';

if (process.send) process.once('message', async ({port,password}) => {
  const pool=fixturePool(port,password,'sigil_cloud_worker','sigil_p20_load');
  try {
    const {createWalletJobQueue}=load('../jobs/wallet-queue');
    const queue=createWalletJobQueue((statement,params)=>pool.query(statement,params),{requireCadence:true});
    const [lease]=await queue.claim(1);
    assert.ok(lease);
    process.send(lease);
    await new Promise(resolve=>process.once('disconnect',resolve));
  } finally {await pool.end();}
});
