import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fixturePool, load} from '../p11/verify-watch-store.mjs';
import {runBoundedPasses} from './staging-invocation.mjs';

function syntheticAddress(index) {
  const {getAddressDecoder} = createRequire(new URL('../../artifacts/api-server/package.json', import.meta.url))('@solana/kit');
  const bytes = Buffer.alloc(32);
  bytes.writeUInt16BE(index, 30);
  return getAddressDecoder().decode(bytes);
}
export const syntheticWallets = () => Array.from({length: 100}, (_, index) => syntheticAddress(index + 1000));
export const syntheticDelegate = () => syntheticAddress(2010);

if (process.send) process.once('message', async ({port, workerPassword, phase, clock}) => {
  const pool = fixturePool(port, workerPassword, 'sigil_cloud_worker');
  try {
    const {createWalletJobQueue, createStagingMonitorPass, createDevnetPilotTransport} =
      load('../jobs/wallet-queue', '../jobs/staging-monitor-pass', '../jobs/devnet-pilot-transport');
    const query = (statement, params) => pool.query(statement, params);
    const queue = createWalletJobQueue(query, {requireCadence: true});
    if (phase === 'interrupt') {
      const [job] = await queue.claim(1);
      assert.ok(job);
      process.send({kind: 'claimed', watchId: job.watchId, fence: job.fence});
      // The parent deliberately terminates this process before releasing the lease.
      await new Promise(resolve => process.once('disconnect', resolve));
      return;
    }
    assert.ok(phase === 'drain' || phase === 'drain-invocation');
    let rpcCalls = 0;
    const cohort = syntheticWallets();
    const wallets = new Set(cohort);
    const transport = createDevnetPilotTransport({origin: 'https://p12-fixture.example.test',
      endpoint: 'https://p12-fixture.example.test/rpc'}, async (url, init) => {
      assert.equal(url, 'https://p12-fixture.example.test/rpc');
      const {id, method, params} = JSON.parse(init.body);
      rpcCalls++;
      if (method === 'getGenesisHash') {
        return Response.json({jsonrpc: '2.0', id, result: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'});
      }
      assert.equal(method, 'getTokenAccountsByOwner');
      assert.ok(wallets.has(params[0]));
      const value = [];
      if (params[0] === cohort[0] && params[1].programId === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA') {
        const token = Buffer.alloc(165);
        token.writeUInt16BE(2011, 30);
        token.writeUInt16BE(1000, 62);
        token.writeBigUInt64LE(500n, 64);
        token.writeUInt32LE(1, 72);
        token.writeUInt16BE(2010, 106);
        token[108] = 1;
        token.writeBigUInt64LE(250n, 121);
        value.push({pubkey: syntheticAddress(2012), account: {owner: params[1].programId, executable: false,
          data: [token.toString('base64'), 'base64']}});
      }
      return Response.json({jsonrpc: '2.0', id, result: {context: {slot: 500}, value}});
    });
    const runPass = createStagingMonitorPass(() => pool.connect(), transport, () => clock);
    if (phase === 'drain-invocation') {
      const report = await runBoundedPasses(runPass);
      process.send({kind: 'drained', stored: report.counts.stored, passes: report.passes, stopReason: report.stopReason, rpcCalls});
    } else {
      const report = await runPass();
      process.send({kind: 'drained', stored: report.stored, rpcCalls});
    }
  } catch (error) {
    process.send({kind: 'failed', error: error?.code ?? error?.name ?? 'Error'});
    process.exitCode = 1;
  } finally {
    await pool.end();
    if (process.connected) process.disconnect();
  }
});
