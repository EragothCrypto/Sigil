import express from 'express';
import { join } from 'node:path';
import { createCloudAccountEraser } from './account-erasure.js';
import type { ConnectCloud } from './account-transaction.js';
import { createOidcFlow } from './oidc-flow.js';
import { createStagingOidcProvider } from './oidc-provider.js';
import { createStagingOidcRouter, STAGING_CALLBACK_PATH } from './oidc-router.js';
import { createOidcStore } from './oidc-store.js';
import { createCloudSessionStore } from './session-store.js';
import { createCloudSessions } from './session.js';
import { createCloudWatchRouter } from './watch-router.js';
import { createCloudWatchStore } from './watch-store.js';
import { createStagingAdminRouter } from './admin-router.js';
import {createMonitoringStatus} from '../jobs/monitoring-status.js';
import {createMonitoringHistory} from '../jobs/monitoring-history.js';
import {createMonitoringExport} from '../jobs/monitoring-export.js';
import {createInboxStore} from '../alerts/inbox-store.js';
import {createLocalDfxRouter} from '../chains/solana/dfx-router.js';
import {createDfxStore} from '../chains/solana/dfx-store.js';
import {createEvmWatchRead} from '../jobs/evm-watch-read.js';

type Options = {
  origin: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  webRoot: string;
  connectWatch: ConnectCloud;
  connectErase: ConnectCloud;
  querySession: Parameters<typeof createCloudSessionStore>[0];
  queryIdentity: Parameters<typeof createOidcStore>[0];
  operator: {issuer: string; clientId: string; clientSecret: string};
  monitoring?: 'paused' | 'synthetic_pilot';
  privateInbox?: boolean;
  deliveryRehearsal?: boolean;
  protocolExposure?: 'local_dfx';
  evmPermissions?: 'local_staging_v1';
  entitlements?: 'synthetic_local_v1';
};

// Only the isolated verifier imports this composition. Distinct hostnames prevent
// the host-only Sigil cookie from reaching the IdP (ports do not scope cookies).
export async function createP11StagingApp(options: Options) {
  if (!/^https:\/\/127\.0\.0\.1:[0-9]+$/.test(options.origin) ||
      !/^https:\/\/localhost:[0-9]+\/realms\/sigil-p11$/.test(options.issuer)) throw new Error('invalid_p11_staging_boundary');
  const sessions = createCloudSessions(createCloudSessionStore(options.querySession));
  const provider = await createStagingOidcProvider({
    issuer: options.issuer, redirectUri: options.origin + STAGING_CALLBACK_PATH,
    clientId: options.clientId, clientSecret: options.clientSecret,
  });
  if (new URL(options.operator.issuer).origin !== new URL(options.issuer).origin ||
      options.operator.clientId === options.clientId || options.operator.clientSecret === options.clientSecret) {
    throw new Error('invalid_operator_separation');
  }
  const admin = await createStagingAdminRouter({...options.operator, origin: options.origin});
  const identity = createOidcFlow({provider, sessions, repository: createOidcStore(options.queryIdentity)});
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!req.secure || req.get('Host') !== new URL(options.origin).host) {res.sendStatus(421); return;}
    res.set({
      // A same-origin HTML form needs a non-null Origin. The OIDC/API routers
      // separately suppress referrers on sensitive callback and API responses.
      'Cache-Control': 'private, no-store', 'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + new URL(options.issuer).origin,
    });
    next();
  });
  app.use(createStagingOidcRouter(options.origin, identity));
  app.use(admin);
  if (options.protocolExposure === 'local_dfx') app.use('/api/sigil', createLocalDfxRouter(options.origin));
  const localEntitlements = options.entitlements === 'synthetic_local_v1';
  app.use('/cloud/api', createCloudWatchRouter({origin: options.origin, sessions, localEntitlements,
    store: createCloudWatchStore(options.connectWatch, {localEntitlements}), eraseAccount: createCloudAccountEraser(options.connectErase),
    monitoringStatus: options.monitoring || options.evmPermissions === 'local_staging_v1'
      ? createMonitoringStatus(options.connectWatch, options.monitoring ?? 'paused',{evmPilot:options.evmPermissions === 'local_staging_v1'}) : undefined,
    monitoringHistory: options.monitoring === 'synthetic_pilot' ? createMonitoringHistory(options.connectWatch) : undefined,
    monitoringExport: options.monitoring === 'synthetic_pilot' ? createMonitoringExport(options.connectWatch) : undefined,
    dfx: options.protocolExposure === 'local_dfx' ? createDfxStore(options.connectWatch) : undefined,
    evm: options.evmPermissions === 'local_staging_v1' ? createEvmWatchRead(options.connectWatch) : undefined,
    inbox: options.monitoring === 'synthetic_pilot' && options.privateInbox
      ? createInboxStore(options.connectWatch, {deliveryRehearsal: options.deliveryRehearsal}) : undefined}));
  app.get('/', (_req, res) => res.redirect(303, '/settings/cloud'));
  app.get(['/settings/cloud', '/watchlist'], (_req, res) => res.sendFile(join(options.webRoot, 'index.html')));
  app.use(express.static(options.webRoot, {index: false, redirect: false, cacheControl: false}));
  return app;
}
