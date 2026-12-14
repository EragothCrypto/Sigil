import {loadWorkerModule} from './p12/load-worker-module.mjs';

try {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !['--once', '--revoked'].includes(mode) ||
      process.env.SIGIL_P12_PROVIDER_CHECK !== 'approved-devnet-control') throw new Error();
  const {checkDevnetProvider, createDevnetPilotTransport} = loadWorkerModule(`
    export {checkDevnetProvider} from './devnet-provider-check.ts';
    export {createDevnetPilotTransport} from './devnet-pilot-transport.ts';`);
  const transport = createDevnetPilotTransport({origin: process.env.SIGIL_P12_RPC_ORIGIN, endpoint: process.env.SIGIL_P12_RPC_ENDPOINT});
  const report = await checkDevnetProvider({wallet: process.env.SIGIL_P12_CONTROL_WALLET,
    delegate: process.env.SIGIL_P12_CONTROL_DELEGATE,
    ...(mode === '--revoked' && {revoked: {account: process.env.SIGIL_P12_CONTROL_TOKEN_ACCOUNT, mint: process.env.SIGIL_P12_CONTROL_MINT}})}, transport);
  console.log(JSON.stringify({kind: 'p12_devnet_provider_control', ...report}));
  if (report.outcome !== (mode === '--revoked' ? 'revocation_observed' : 'fixture_observed')) process.exitCode = 2;
} catch {
  console.error(JSON.stringify({kind: 'p12_devnet_provider_control_refused_or_failed'}));
  process.exitCode = 1;
}
