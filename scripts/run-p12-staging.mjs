import {createRequire} from 'node:module';
import {checkServerIdentity} from 'node:tls';
import {parseInvocation, runInvocation} from './p12/staging-invocation.mjs';
import {loadWorkerModule} from './p12/load-worker-module.mjs';

try {
  const config = parseInvocation(process.argv.slice(2), process.env);
  const {Pool} = createRequire(new URL('../lib/db/package.json', import.meta.url))('pg');
  const entry = loadWorkerModule(`export {createStagingMonitorPass} from './staging-monitor-pass.ts';
    export {createDevnetPilotTransport} from './devnet-pilot-transport.ts';`);
  const report = await runInvocation(config, {
    openPool: connectionString => {
      const database = new URL(connectionString);
      const host = database.hostname.replace(/^\[|\]$/g, '');
      return new Pool({host, port: Number(database.port || 5432), database: database.pathname.slice(1),
        user: database.username, password: decodeURIComponent(database.password), max: 4, connectionTimeoutMillis: 5000,
        // Match the configured identity even when pg omits TLS SNI for a literal IP.
        ssl: {rejectUnauthorized: true, checkServerIdentity: (_name, certificate) => checkServerIdentity(host, certificate)},
        options: '-c statement_timeout=5000 -c lock_timeout=5000', application_name: 'sigil-p12-staging-worker'});
    },
    createTransport: entry.createDevnetPilotTransport,
    createPass: entry.createStagingMonitorPass,
  });
  console.log(JSON.stringify(report));
} catch {
  // Driver/build exceptions may include trusted endpoints. Never emit them.
  console.error(JSON.stringify({kind: 'p12_staging_invocation_refused_or_failed'}));
  process.exitCode = 1;
}
