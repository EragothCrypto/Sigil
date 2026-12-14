import { json, Router, type ErrorRequestHandler } from 'express';
import { scanDfxReport } from './dfx-report.js';
import { validSolanaAddress } from './wallet-state.js';

export function createLocalDfxRouter(origin: string, scan: typeof scanDfxReport = scanDfxReport) {
  if (!/^https:\/\/127\.0\.0\.1:[0-9]+$/.test(origin) || new URL(origin).origin !== origin) {
    throw new Error('local_dfx_boundary');
  }
  const router = Router();
  let active = false;
  router.post('/monitor/v2/solana/protocols/drift-dfx/check', (req, res, next) => {
    res.set({'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer'});
    const site = req.get('Sec-Fetch-Site');
    if (req.get('Origin') !== origin || (site !== undefined && site !== 'same-origin')) {
      res.status(403).json({error: 'local_dfx_origin_denied'});
      return;
    }
    if (!req.is('application/json')) {res.status(415).json({error: 'invalid_dfx_request'}); return;}
    next();
  }, json({limit: '2kb', strict: true}), async (req, res) => {
    const body: unknown = req.body;
    if (typeof body !== 'object' || body === null || Array.isArray(body) ||
        Object.keys(body).length !== 3 || !['wallet','cluster','includeHistory'].every(key => Object.hasOwn(body,key))) {
      res.status(400).json({error: 'invalid_dfx_request'});
      return;
    }
    const {wallet, cluster, includeHistory} = body as Record<string, unknown>;
    if (!validSolanaAddress(wallet) || (cluster !== 'mainnet-beta' && cluster !== 'devnet') || typeof includeHistory !== 'boolean') {
      res.status(400).json({error: 'invalid_dfx_request'});
      return;
    }
    if (active) {res.status(429).json({error: 'local_dfx_busy'}); return;}
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const closed = () => {if (!res.writableEnded) cancel();};
    active = true;
    req.on('aborted', cancel); res.on('close', closed);
    try {
      if (req.aborted || res.destroyed) cancel();
      if (!controller.signal.aborted) {
        const report = await scan({wallet, cluster}, {includeHistory, signal: controller.signal});
        if (!controller.signal.aborted) res.json(report);
      }
    } finally {
      req.off('aborted', cancel); res.off('close', closed);
      active = false;
    }
  });
  const sanitize: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) {next(error); return;}
    const status = (error as {status?: unknown})?.status;
    const invalid = status === 400 || status === 413;
    res.status(invalid ? status : 503).json({error: invalid ? 'invalid_dfx_request' : 'local_dfx_unavailable'});
  };
  router.use(sanitize);
  return router;
}
