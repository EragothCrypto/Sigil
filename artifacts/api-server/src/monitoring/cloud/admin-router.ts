import { Router } from 'express';
import { createOidcAttemptFlow, oidcAttemptCookie, OPERATOR_ATTEMPT_COOKIE, type OidcAttempt } from './oidc-flow.js';
import { createStagingOidcProvider } from './oidc-provider.js';
import { readOpaqueCookie } from './session.js';

const base = '/staging-operator';
const callback = base + '/callback';

export async function createStagingAdminRouter(options: {origin: string; issuer: string; clientId: string; clientSecret: string}) {
  const {origin, issuer} = options;
  if (!/^https:\/\/127\.0\.0\.1:[0-9]+$/.test(origin) ||
      !/^https:\/\/localhost:[0-9]+\/realms\/sigil-p11-operator$/.test(issuer)) throw new Error('invalid_operator_boundary');
  const provider = await createStagingOidcProvider({...options, redirectUri: origin + callback, operatorStatusOnly: true});
  const pending = new Map<string, OidcAttempt>();
  const flow = createOidcAttemptFlow({provider, repository: {
    async save(id, attempt) {
      const now = Date.now();
      for (const [key, value] of pending) if (value.expiresAt <= now) pending.delete(key);
      if (pending.size >= 64) throw new Error('operator_attempt_limit');
      pending.set(id, attempt);
    },
    async consume(id, state, now) {
      const attempt = pending.get(id);
      if (!attempt || attempt.state !== state || attempt.expiresAt <= now) return null;
      pending.delete(id);
      return attempt;
    },
  }});
  const router = Router();
  router.get(base, (_req, res) => {
    res.type('html').send('<!doctype html><html lang="en"><title>Sigil staging operator</title>' +
      '<main><h1>Sigil staging operator</h1><form method="post" action="/staging-operator/login">' +
      '<button type="submit">Authenticate for staging status</button></form></main></html>');
  });
  router.post(base + '/login', async (req, res) => {
    res.set({'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer'});
    const site = req.get('Sec-Fetch-Site');
    if (req.get('Origin') !== origin || (site !== undefined && !['same-origin', 'none'].includes(site))) {
      res.status(403).json({error: 'operator_origin_denied'}); return;
    }
    try {
      const attempt = await flow.start();
      res.set('Set-Cookie', oidcAttemptCookie(attempt.browserToken, OPERATOR_ATTEMPT_COOKIE)).redirect(303, attempt.authorizationUrl);
    } catch {res.status(503).json({error: 'operator_unavailable'});}
  });
  router.get(callback, async (req, res) => {
    res.set({'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer'});
    const token = readOpaqueCookie(req.get('Cookie'), OPERATOR_ATTEMPT_COOKIE);
    res.append('Set-Cookie', oidcAttemptCookie(null, OPERATOR_ATTEMPT_COOKIE));
    const offset = req.originalUrl.indexOf('?');
    try {
      await flow.verify(offset < 0 ? '' : req.originalUrl.slice(offset + 1), token);
      res.json({scope: 'staging_status', backgroundMonitoring: 'off'});
    } catch {res.status(403).json({error: 'operator_access_denied'});}
  });
  return router;
}
