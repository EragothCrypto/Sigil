import assert from 'node:assert/strict';
import {test} from 'node:test';
import {loadWorkerModule} from '../load-worker-module.mjs';

test('builds only the fresh fixture instructions, with a signed mint and unsigned wallet fee payer', async () => {
  const {buildFixture} = loadWorkerModule("export {buildFixture} from '../../../../../scripts/p12/phantom-fixture/transaction.mjs';");
  const wallet = '9w2e3kpt5XUQXLdGb51nRWZoh4JFs6FL7TdEYsvKq6Wb';
  const fixture = await buildFixture(wallet, {blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 150n}, 1461600n);
  assert.equal(fixture.instructions.length, 5);
  assert.deepEqual(fixture.instructions.slice(-2).map(item => Array.from(item.data)),
    [[14,10,0,0,0,0,0,0,0,0], [13,1,0,0,0,0,0,0,0,0]]);
  assert.equal(fixture.signatures[wallet], null);
  assert.equal(fixture.signatures[fixture.mint].length, 64);
  assert.notEqual(fixture.delegate, wallet);
  assert.notEqual(fixture.delegate, fixture.mint);
});

test('revoke is pinned to the original Devnet fixture and is unsigned', async () => {
  const {buildRevoke, control} = loadWorkerModule("export {buildRevoke, control} from '../../../../../scripts/p12/phantom-fixture/transaction.mjs';");
  const lifetime = {blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 150n};
  await assert.rejects(() => buildRevoke(control.delegate, lifetime), /Test-Wallet/);
  const result = await buildRevoke(control.wallet, lifetime);
  assert.equal(result.instructions.length, 1);
  assert.equal(result.instructions[0].accounts[0].address, control.ata);
  assert.deepEqual(Array.from(result.instructions[0].data), [5]);
  assert.equal(result.signatures[control.wallet], null);
});
