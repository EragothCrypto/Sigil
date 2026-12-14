import { Router, type IRouter, type RequestHandler } from 'express';
import { OIDC_ATTEMPT_COOKIE, oidcAttemptCookie, type createOidcFlow } from './oidc-flow.js';
import { cloudSessionCookie, readCloudSessionCookie, readOpaqueCookie } from './session.js';

export const STAGING_LOGIN_PATH = '/cloud/auth/login';
export const STAGING_CALLBACK_PATH = '/cloud/auth/callback';
const SETTINGS_PATH = '/settings/cloud';

// This router belongs only to a future explicitly enabled HTTPS staging composition.
export function createStagingOidcRouter(origin: string, flow: ReturnType<typeof createOidcFlow>): IRouter {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin ||
      new URL(STAGING_CALLBACK_PATH, url).href !== flow.redirectUri) throw new Error('invalid_staging_oidc_origin');
  const router = Router();
  const privateResponse: RequestHandler = (_req, res, next) => {
    res.set({'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer'});
    next();
  };
  router.post(STAGING_LOGIN_PATH, privateResponse, async (req, res) => {
    const site = req.get('Sec-Fetch-Site');
    if (req.get('Origin') !== origin || (site !== undefined && !['same-origin', 'none'].includes(site))) {
      res.status(403).json({error: 'staging_origin_denied'});
      return;
    }
    try {
      const attempt = await flow.start();
      res.set('Set-Cookie', oidcAttemptCookie(attempt.browserToken)).redirect(303, attempt.authorizationUrl);
    } catch { res.status(503).json({error: 'staging_login_unavailable'}); }
  });
  router.get(STAGING_CALLBACK_PATH, privateResponse, async (req, res) => {
    const header = req.get('Cookie');
    const offset = req.originalUrl.indexOf('?');
    res.append('Set-Cookie', oidcAttemptCookie(null));
    try {
      const session = await flow.finish(offset < 0 ? '' : req.originalUrl.slice(offset + 1),
        readOpaqueCookie(header, OIDC_ATTEMPT_COOKIE), readCloudSessionCookie(header));
      res.append('Set-Cookie', cloudSessionCookie(session.token)).redirect(303, SETTINGS_PATH);
    } catch { res.status(401).json({error: 'staging_login_failed'}); }
  });
  return router;
}
