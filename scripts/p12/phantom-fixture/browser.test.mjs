import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {loadWorkerModule} from '../load-worker-module.mjs';
import {test} from 'node:test';

test('the local wallet UI refuses Mainnet and reports a mocked finalized Devnet transaction', async () => {
  const {chromium} = createRequire(import.meta.url)('playwright');
  const {getAddressEncoder} = createRequire(new URL('../../../artifacts/api-server/package.json', import.meta.url))('@solana/kit');
  const {control} = loadWorkerModule("export {control} from '../../../../../scripts/p12/phantom-fixture/transaction.mjs';");
  const server = spawn(process.execPath, [fileURLToPath(new URL('../../run-p12-phantom-fixture.mjs', import.meta.url)), '0'],
    {stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true});
  const exited = once(server, 'exit');
  const browser = await chromium.launch({channel: 'chrome', headless: true});
  try {
    const [output] = await Promise.race([once(server.stdout, 'data'), exited.then(() => {throw new Error('Fixture server exited early');})]);
    const origin = output.toString().trim();
    assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/);
    for (const {chain, revoke, wrong} of [{chain: 'solana:mainnet'}, {chain: 'solana:devnet'},
      {chain: 'solana:devnet', revoke: true, wrong: true}, {chain: 'solana:devnet', revoke: true}]) {
      const page = await browser.newPage({viewport: {width: 390, height: 840}});
      const owner = revoke && !wrong ? control.wallet : 'So11111111111111111111111111111111111111112';
      await page.addInitScript(({chain, owner}) => {
        const account = {address: owner, chains: [chain]};
        window.addEventListener('wallet-standard:app-ready', event => event.detail.register({name: 'Phantom', accounts: [account], features: {
          'standard:connect': {connect: async () => ({accounts: [account]})},
          'solana:signAndSendTransaction': {signAndSendTransaction: async ({transaction, chain}) => {
            if (chain !== 'solana:devnet' || transaction.length < 100) throw new Error('unexpected request');
            return [{signature: new Uint8Array(64).fill(7)}];
          }},
        }}));
      }, {chain, owner});
      const token = Buffer.alloc(165);
      const addressBytes = getAddressEncoder();
      token.set(addressBytes.encode(control.mint), 0);
      token.set(addressBytes.encode(control.wallet), 32);
      token.writeBigUInt64LE(10n, 64);
      token.writeUInt32LE(1, 72);
      token.set(addressBytes.encode(control.delegate), 76);
      token[108] = 1;
      token.writeBigUInt64LE(1n, 121);
      let requests = 0;
      await page.route('**/rpc', route => {
        requests++;
        const {id, method} = route.request().postDataJSON();
        const results = {getGenesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
          getMinimumBalanceForRentExemption: 1461600,
          getAccountInfo: {context: {slot: 123}, value: {data: [token.toString('base64'), 'base64'],
            owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', executable: false, lamports: 100, rentEpoch: 1, space: 165}},
          getLatestBlockhash: {context: {slot: 123}, value: {blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 150}},
          getSignatureStatuses: {context: {slot: 124}, value: [{slot: 123, confirmations: null, err: null, confirmationStatus: 'finalized'}]},
        };
        return route.fulfill({json: {jsonrpc: '2.0', id, result: results[method]}});
      });
      await page.goto(origin + (revoke ? '/?revoke=1' : '/'));
      await page.getByRole('button', {name: revoke ? 'Widerruf in Phantom vorbereiten' : 'In Phantom vorbereiten'}).click();
      if (chain === 'solana:mainnet') {
        await page.getByText('In Phantom zuerst Solana Devnet aktivieren und diese Seite neu laden.').waitFor();
        assert.equal(requests, 0);
      } else if (wrong) {
        await page.getByText('Bitte die ursprüngliche Test-Wallet in Phantom wählen.').waitFor();
        assert.equal(requests, 0);
      } else {
        await page.getByText(revoke ? 'Finalisiert. Widerruf bestätigt.' : 'Finalisiert. Test-Wallet und Delegate sind bereit.').waitFor();
        assert.equal(requests, 4);
        assert.equal(await page.locator('#owner').textContent(), owner);
        assert.match(await page.locator('#delegate').textContent(), /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.close();
    }
  } finally {await browser.close(); server.kill(); await exited;}
});
