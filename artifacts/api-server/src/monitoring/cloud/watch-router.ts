import { json, Router, type ErrorRequestHandler, type IRouter } from 'express';
import { cloudSessionCookie, readCloudSessionCookie, type CloudSession, type createCloudSessions } from './session.js';
import { parseWatchSelection } from './watch-contract.js';
import { CloudWatchRefusal, type createCloudWatchStore } from './watch-store.js';
import { CLOUD_ERASE_CONFIRMATION, type createCloudAccountEraser } from './account-erasure.js';
import type { createMonitoringStatus } from '../jobs/monitoring-status.js';
import type { createMonitoringHistory } from '../jobs/monitoring-history.js';
import { cloudAccountId } from './account-transaction.js';
import { parseMonitoringExport, type createMonitoringExport } from '../jobs/monitoring-export.js';
import { parseInboxItemKey, parseInboxOptIn, type createInboxStore } from '../alerts/inbox-store.js';
import type { createDfxStore } from '../chains/solana/dfx-store.js';
import type { createEvmWatchRead } from '../jobs/evm-watch-read.js';

type Dependencies = {
  origin: string;
  sessions: ReturnType<typeof createCloudSessions>;
  store: ReturnType<typeof createCloudWatchStore>;
  eraseAccount?: ReturnType<typeof createCloudAccountEraser>;
  monitoringStatus?: ReturnType<typeof createMonitoringStatus>;
  monitoringHistory?: ReturnType<typeof createMonitoringHistory>;
  monitoringExport?: ReturnType<typeof createMonitoringExport>;
  inbox?: ReturnType<typeof createInboxStore>;
  dfx?: ReturnType<typeof createDfxStore>;
  evm?: ReturnType<typeof createEvmWatchRead>;
  localEntitlements?: boolean;
};
const emptyJson = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === 0;

// The production router does not mount this factory. The caller owns staging isolation and trusted identity setup.
export function createCloudWatchRouter({origin, sessions, store, eraseAccount, monitoringStatus, monitoringHistory, monitoringExport, inbox, dfx, evm, localEntitlements}: Dependencies): IRouter {
  const trusted = new URL(origin);
  if (trusted.protocol !== 'https:' || trusted.origin !== origin) throw new Error('invalid_cloud_origin');
  if (dfx && (trusted.hostname !== '127.0.0.1' || !trusted.port)) throw new Error('invalid_dfx_staging_origin');
  if (evm && (trusted.hostname !== '127.0.0.1' || !trusted.port)) throw new Error('invalid_evm_staging_origin');
  if (localEntitlements && (trusted.hostname !== '127.0.0.1' || !trusted.port)) throw new Error('invalid_entitlements_staging_origin');
  const router = Router();
  router.use(async (req, res, next) => {
    res.set({'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer'});
    res.vary('Cookie');
    const requestOrigin = req.get('Origin');
    const fetchSite = req.get('Sec-Fetch-Site');
    const read = req.method === 'GET' || req.method === 'HEAD';
    if ((requestOrigin !== undefined && requestOrigin !== origin) ||
        (fetchSite !== undefined && !['same-origin', 'none'].includes(fetchSite)) ||
        (!read && requestOrigin !== origin)) {
      res.status(403).json({error: 'cloud_origin_denied'});
      return;
    }
    const session = await sessions.resolve(readCloudSessionCookie(req.get('Cookie')));
    if (!session) {
      res.status(401).json({error: 'cloud_session_required'});
      return;
    }
    if (!read && !sessions.canMutate(session, req.get('X-Sigil-Csrf'))) {
      res.status(403).json({error: 'cloud_csrf_denied'});
      return;
    }
    res.locals.cloudSession = session;
    next();
  });
  router.use(json({limit: '12kb', strict: true}));

  router.get('/session', (_req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    res.json({csrfToken: session.csrfToken, expiresAt: session.expiresAt, consentVersion: store.consentVersion});
  });
  router.get('/watches', async (_req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    res.json({watches: await store.list(session.accountId)});
  });
  if (localEntitlements) router.get('/entitlements', async (_req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    res.json(await store.entitlements(session.accountId));
  });
  router.get('/monitoring', async (_req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    const status = monitoringStatus ? await monitoringStatus(session.accountId) : {mode: 'paused', watches: []};
    res.json({...status, ...(inbox && status.mode === 'synthetic_pilot' ? {privateInbox: true} : {}),
      ...(dfx ? {protocolExposure: 'drift-dfx'} : {}),...(evm ? {evmPermissions:'local_staging_v1'} : {}),
      ...(localEntitlements ? {localEntitlements:'local-entitlements-v1'} : {})});
  });
  if (evm) router.get('/monitoring/watches/:id/evm-permissions',async (req,res)=>{
    const session:CloudSession = res.locals.cloudSession;
    const report = await evm(session.accountId,req.params.id);
    if (!report) {res.status(404).json({error:'watch_not_found'});return;}
    res.json(report);
  });
  if (monitoringHistory) router.get('/monitoring/watches/:id', async (req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    const result = cloudAccountId.test(req.params.id) ? await monitoringHistory(session.accountId, req.params.id) : null;
    if (result === null) {res.status(404).json({error: 'watch_not_found'}); return;}
    res.json(result);
  });
  if (monitoringExport) router.post('/monitoring/watches/:id/export', async (req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    if (!sessions.isRecent(session)) {res.status(403).json({error: 'cloud_recent_auth_required'}); return;}
    const params = parseMonitoringExport(req.body);
    if (!params) {res.status(400).json({error: 'invalid_cloud_export'}); return;}
    const archive = await monitoringExport(session.accountId, req.params.id, params);
    if (!archive) {res.status(404).json({error: 'watch_not_found'}); return;}
    res.set('Content-Disposition', 'attachment; filename="sigil-monitoring-export.json"').json(archive);
  });
  if (inbox) {
    router.get('/monitoring/watches/:id/inbox', async (req, res) => {
      const session: CloudSession = res.locals.cloudSession;
      const result = await inbox.read(session.accountId, req.params.id);
      if (!result) {res.status(404).json({error: 'watch_not_found'}); return;}
      res.json(result);
    });
    router.patch('/monitoring/watches/:id/inbox', async (req, res) => {
      const session: CloudSession = res.locals.cloudSession;
      const optIn = parseInboxOptIn(req.body);
      if (optIn === null) {res.status(400).json({error: 'invalid_inbox_preference'}); return;}
      if (!await inbox.setOptIn(session.accountId, req.params.id, optIn)) {res.status(404).json({error: 'watch_not_found'}); return;}
      res.status(204).end();
    });
    router.post('/monitoring/watches/:id/inbox/ack', async (req, res) => {
      const session: CloudSession = res.locals.cloudSession;
      const key = parseInboxItemKey(req.body);
      if (!key) {res.status(400).json({error: 'invalid_inbox_item'}); return;}
      if (!await inbox.ack(session.accountId, req.params.id, key)) {res.status(404).json({error: 'inbox_item_not_found'}); return;}
      res.status(204).end();
    });
    router.post('/monitoring/watches/:id/inbox/export', async (req, res) => {
      const session: CloudSession = res.locals.cloudSession;
      if (!sessions.isRecent(session)) {res.status(403).json({error: 'cloud_recent_auth_required'}); return;}
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) ||
          Object.keys(req.body).length !== 1 || !Object.hasOwn(req.body, 'cursor')) {
        res.status(400).json({error: 'invalid_cloud_export'}); return;
      }
      const cursor = req.body.cursor === null ? null : parseInboxItemKey(req.body.cursor);
      if (cursor === null && req.body.cursor !== null) {res.status(400).json({error: 'invalid_cloud_export'}); return;}
      const archive = await inbox.exportPage(session.accountId, req.params.id, cursor);
      if (!archive) {res.status(404).json({error: 'watch_not_found'}); return;}
      res.set('Content-Disposition', 'attachment; filename="sigil-inbox-export.json"').json(archive);
    });
  }
  if (dfx) {
    const protocol = '/monitoring/watches/:id/protocols/drift-dfx';
    let capturePending = false;
    router.get(protocol, async (req, res) => {
      const session: CloudSession = res.locals.cloudSession;
      const archive = await dfx.exportArchive(session.accountId, req.params.id);
      if (!archive) {res.status(404).json({error: 'watch_not_found'}); return;}
      res.json({watchId: archive.watchId, optedIn: typeof archive.optedInAt === 'string',
        includeHistory: archive.includeHistory === true, latestFresh: archive.latestFresh === true,
        latest: Array.isArray(archive.items) ? archive.items[0] ?? null : null});
    });
    router.patch(protocol, async (req, res) => {
      const session: CloudSession = res.locals.cloudSession;
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 2 ||
          !Object.hasOwn(body,'enabled') || !Object.hasOwn(body,'includeHistory') ||
          typeof body.enabled !== 'boolean' || typeof body.includeHistory !== 'boolean' || (!body.enabled && body.includeHistory)) {
        res.status(400).json({error: 'invalid_dfx_consent'}); return;
      }
      if (body.enabled && !sessions.isRecent(session)) {res.status(403).json({error: 'cloud_recent_auth_required'}); return;}
      if (!await dfx.setConsent(session.accountId, req.params.id, body.enabled, body.includeHistory)) {
        res.status(404).json({error: 'watch_not_found'}); return;
      }
      res.sendStatus(204);
    });
    router.post(protocol + '/capture', async (req, res) => {
      if (!emptyJson(req.body)) {res.status(400).json({error: 'invalid_dfx_request'}); return;}
      const id = req.params.id;
      if (typeof id !== 'string' || !cloudAccountId.test(id)) {res.status(404).json({error: 'dfx_capture_not_applied'}); return;}
      if (capturePending) {res.status(429).json({error: 'local_dfx_busy'}); return;}
      const session: CloudSession = res.locals.cloudSession;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      const closed = () => {if (!res.writableEnded) cancel();};
      req.on('aborted', cancel); res.on('close', closed);
      capturePending = true;
      try {
        if (req.aborted || res.destroyed) cancel();
        const result = await dfx.capture(session.accountId, id, controller.signal);
        if (controller.signal.aborted) return;
        if (!result) {res.status(404).json({error: 'dfx_capture_not_applied'}); return;}
        res.json(result);
      } finally {req.off('aborted', cancel); res.off('close', closed); capturePending = false;}
    });
    router.post(protocol + '/export', async (req, res) => {
      const session: CloudSession = res.locals.cloudSession;
      if (!sessions.isRecent(session)) {res.status(403).json({error: 'cloud_recent_auth_required'}); return;}
      if (!emptyJson(req.body)) {res.status(400).json({error: 'invalid_cloud_export'}); return;}
      const id = req.params.id;
      const archive = typeof id === 'string' ? await dfx.exportArchive(session.accountId, id) : null;
      if (!archive) {res.status(404).json({error: 'watch_not_found'}); return;}
      res.set('Content-Disposition', 'attachment; filename="sigil-dfx-export.json"').json(archive);
    });
  }
  router.get('/preferences', async (_req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    res.json({preferences: await store.preferences(session.accountId)});
  });
  router.patch('/preferences', async (req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    res.json({preferences: await store.updatePreferences(session.accountId, req.body)});
  });
  router.post('/watches/import', async (req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    if (!parseWatchSelection(req.body)) {
      res.status(400).json({error: 'bad_selection'});
      return;
    }
    res.json({watches: await store.importSelected(session.accountId, req.body)});
  });
  router.patch('/watches/:id', async (req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    const input = req.body as unknown;
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).length !== 1 || !Object.hasOwn(input, 'label')) {
      res.status(400).json({error: 'bad_watch'});
      return;
    }
    const watch = await store.rename(session.accountId, req.params.id, (input as {label: unknown}).label);
    if (!watch) {res.status(404).json({error: 'watch_not_found'}); return;}
    res.json({watch});
  });
  router.delete('/watches/:id', async (req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    await store.remove(session.accountId, req.params.id);
    res.status(204).end();
  });
  router.post('/export', async (_req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    if (!sessions.isRecent(session)) {
      res.status(403).json({error: 'cloud_recent_auth_required'});
      return;
    }
    const archive = await store.exportAccount(session.accountId);
    res.set('Content-Disposition', 'attachment; filename="sigil-cloud-export.json"').json(archive);
  });
  router.post('/logout', async (_req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    await sessions.revoke(session);
    res.set('Set-Cookie', cloudSessionCookie(null)).status(204).end();
  });
  if (eraseAccount) router.post('/account/erase', async (req, res) => {
    const session: CloudSession = res.locals.cloudSession;
    if (!sessions.isRecent(session)) {
      res.status(403).json({error: 'cloud_recent_auth_required'});
      return;
    }
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).length !== 1 || body.confirmation !== CLOUD_ERASE_CONFIRMATION) {
      res.status(400).json({error: 'cloud_erase_confirmation_required'});
      return;
    }
    await eraseAccount(session.accountId);
    res.set('Set-Cookie', cloudSessionCookie(null)).status(204).end();
  });
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) {next(error); return;}
    if (error instanceof CloudWatchRefusal) {
      const status = error.code === 'account_unavailable' ? 401 : error.code === 'watch_limit' ? 409
        : error.code === 'entitlement_unavailable' ? 503 : 400;
      res.status(status).json({error: error.code});
      return;
    }
    if (error?.type === 'entity.too.large' || error?.type === 'entity.parse.failed') {
      res.status(error.type === 'entity.too.large' ? 413 : 400).json({error: 'invalid_cloud_request'});
      return;
    }
    res.status(503).json({error: 'cloud_unavailable'});
  };
  router.use(handleError);
  return router;
}
