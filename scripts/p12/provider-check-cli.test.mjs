import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp, readFile, unlink, rmdir} from 'node:fs/promises';
import {createServer} from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {syntheticWallets, syntheticDelegate} from './pilot-worker.mjs';

const exec = promisify(execFile);
const legacy = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const genesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

test('standalone Devnet control requires trusted TLS and returns a redacted report over loopback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigil-p12-https-'));
  const key = join(dir, 'fixture.p12');
  const cert = join(dir, 'fixture.pem');
  const passphrase = randomBytes(32).toString('hex');
  let server;
  try {
    await exec('keytool', ['-genkeypair', '-alias', 'p12-fixture', '-keyalg', 'RSA', '-keysize', '2048', '-storetype', 'PKCS12',
      '-keystore', key, '-storepass', passphrase, '-dname', 'CN=localhost', '-ext', 'SAN=ip:127.0.0.1', '-validity', '1', '-noprompt'],
    {timeout: 20000, windowsHide: true});
    await exec('keytool', ['-exportcert', '-rfc', '-alias', 'p12-fixture', '-keystore', key, '-storepass', passphrase, '-file', cert],
      {timeout: 20000, windowsHide: true});
    const [wallet, account] = syntheticWallets();
    const delegate = syntheticDelegate();
    const token = Buffer.alloc(165);
    token.writeUInt16BE(1000, 62);
    token.writeBigUInt64LE(500n, 64);
    token.writeUInt32LE(1, 72);
    token.writeUInt16BE(2010, 106);
    token[108] = 1;
    token.writeBigUInt64LE(250n, 121);
    let calls = 0;
    const failures = [];
    server = createServer({pfx: await readFile(key), passphrase}, async (req, res) => {
      try {
        assert.equal(req.method, 'POST');
        assert.equal(req.url, '/fixture?api-key=local-control-secret');
        let body = '';
        for await (const chunk of req) body += chunk;
        const {id, method, params} = JSON.parse(body);
        calls++;
        let result = genesis;
        if (method !== 'getGenesisHash') {
          assert.equal(method, 'getTokenAccountsByOwner');
          assert.equal(params[0], wallet);
          assert.equal(params[2].commitment, 'finalized');
          result = {context: {slot: 500 + Math.floor((calls - 1) / 3)}, value: params[1].programId === legacy
            ? [{pubkey: account, account: {owner: legacy, executable: false, data: [token.toString('base64'), 'base64']}}] : []};
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({jsonrpc: '2.0', id, result}));
      } catch (error) {failures.push(error); res.writeHead(400).end();}
    });
    await new Promise((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
    const origin = `https://127.0.0.1:${server.address().port}`;
    const env = {...process.env, SIGIL_P12_PROVIDER_CHECK: 'approved-devnet-control', SIGIL_P12_RPC_ORIGIN: origin,
      SIGIL_P12_RPC_ENDPOINT: `${origin}/fixture?api-key=local-control-secret`,
      SIGIL_P12_CONTROL_WALLET: wallet, SIGIL_P12_CONTROL_DELEGATE: delegate};
    delete env.NODE_OPTIONS;
    delete env.NODE_EXTRA_CA_CERTS;
    delete env.NODE_TLS_REJECT_UNAUTHORIZED;
    const script = fileURLToPath(new URL('../check-p12-devnet-provider.mjs', import.meta.url));
    const run = extra => exec(process.execPath, [script, '--once'], {env: {...env, ...extra}, timeout: 15000, windowsHide: true});
    await assert.rejects(() => run({}), error => error.code === 2 && JSON.parse(error.stdout).outcome === 'unavailable');
    assert.equal(calls, 0);
    const {stdout, stderr} = await run({NODE_EXTRA_CA_CERTS: cert});
    const report = JSON.parse(stdout);
    assert.equal(report.outcome, 'fixture_observed');
    assert.equal(report.requests, 15);
    assert.equal(calls, 15);
    assert.deepEqual(failures, []);
    for (const value of [origin, wallet, delegate, 'local-control-secret']) assert.ok(!(stdout + stderr).includes(value));
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    for (const file of [key, cert]) await unlink(file).catch(error => {if (error.code !== 'ENOENT') throw error;});
    await rmdir(dir);
  }
});
