import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const requireApi = createRequire(new URL('../artifacts/api-server/package.json', import.meta.url));
const {build} = requireApi('esbuild');
const port = Number(process.argv[2] ?? '5194');
if (!Number.isInteger(port) || (port !== 0 && port < 1024) || port > 65535) throw new Error('Invalid local port');
const revokeOnly = process.argv[3] === '--revoke';
if (process.argv.length > 4 || (process.argv[3] !== undefined && !revokeOnly)) throw new Error('Expected optional --revoke mode');
const {outputFiles: [bundle]} = await build({entryPoints: [fileURLToPath(new URL('./p12/phantom-fixture/browser.mjs', import.meta.url))],
  nodePaths: [fileURLToPath(new URL('../artifacts/api-server/node_modules/', import.meta.url))],
  bundle: true, platform: 'browser', format: 'esm', write: false});
const html = await readFile(new URL('./p12/phantom-fixture/index.html', import.meta.url));
const reads = new Set(['getGenesisHash', 'getMinimumBalanceForRentExemption', 'getLatestBlockhash', 'getSignatureStatuses', 'getAccountInfo']);
const server = createServer(async (req, res) => {
  const host = `127.0.0.1:${server.address().port}`;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
  if (req.headers.host !== host) {res.writeHead(421).end(); return;}
  if (revokeOnly && req.method === 'GET' && req.url === '/') {res.writeHead(303, {Location: '/?revoke=1'}).end(); return;}
  if (req.method === 'GET' && ['/', '/?revoke=1'].includes(req.url)) {res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}).end(html); return;}
  if (req.method === 'GET' && req.url === '/fixture.mjs') {res.writeHead(200, {'Content-Type': 'text/javascript'}).end(bundle.contents); return;}
  if (req.method !== 'POST' || req.url !== '/rpc' || req.headers.origin !== `http://${host}`) {res.writeHead(404).end(); return;}
  try {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 1024) {res.writeHead(413).end(); return;}
    }
    const call = JSON.parse(body);
    if (call?.jsonrpc !== '2.0' || !reads.has(call.method) || !Array.isArray(call.params)) {res.writeHead(400).end(); return;}
    const reply = await fetch('https://api.devnet.solana.com', {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: {'Content-Type': 'application/json'}, body});
    res.writeHead(reply.status, {'Content-Type': 'application/json'}).end(await reply.text());
  } catch {res.writeHead(503).end();}
});
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? 'Port belegt. Starte das Tool mit Port 0, um einen freien Port zu waehlen.' : error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}${revokeOnly ? '/?revoke=1' : ''}`));
