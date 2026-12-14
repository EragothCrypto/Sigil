import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const CLOUD_SESSION_COOKIE = '__Host-sigil-cloud';
const SESSION_MS = 8 * 60 * 60 * 1000;
const RECENT_MS = 10 * 60 * 1000;
const opaque = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const derive = (purpose: string, token: string) =>
  createHash('sha256').update(purpose).update('\0').update(token).digest('base64url');

export type CloudSessionRecord = Readonly<{
  accountId: string;
  authenticatedAt: number;
  issuedAt: number;
  expiresAt: number;
}>;
export type CloudSession = CloudSessionRecord & Readonly<{digest: string; csrfToken: string}>;
export type CloudSessionRepository = {
  save(digest: string, record: CloudSessionRecord): Promise<unknown>;
  find(digest: string): Promise<CloudSessionRecord | null>;
  revoke(digest: string): Promise<unknown>;
};

export function readCloudSessionCookie(header: string | undefined) {
  return readOpaqueCookie(header, CLOUD_SESSION_COOKIE);
}

export function readOpaqueCookie(header: string | undefined, name: string) {
  if (!header || header.length > 8192) return null;
  const hits = header.split(';').map(part => part.trim()).filter(part => part.startsWith(`${name}=`));
  const token = hits.length === 1 ? hits[0].slice(name.length + 1) : '';
  return opaque.test(token) ? token : null;
}

export function cloudSessionCookie(token: string | null) {
  if (token !== null && !opaque.test(token)) throw new Error('invalid_cloud_session_token');
  return `${CLOUD_SESSION_COOKIE}=${token ?? ''}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${token ? SESSION_MS / 1000 : 0}`;
}

export function createCloudSessions(repository: CloudSessionRepository, now = Date.now) {
  return {
    // authenticatedAt is an already verified provider authentication timestamp, not a browser input.
    async issue(accountId: string, authenticatedAt: number) {
      const issuedAt = now();
      if (!uuid.test(accountId) || !Number.isSafeInteger(authenticatedAt) || authenticatedAt < 0 || authenticatedAt > issuedAt) {
        throw new Error('invalid_cloud_identity');
      }
      const token = randomBytes(32).toString('base64url');
      const record = {accountId, authenticatedAt, issuedAt, expiresAt: issuedAt + SESSION_MS};
      await repository.save(derive('sigil-cloud-session-v1', token), record);
      return {token, expiresAt: record.expiresAt};
    },
    async resolve(token: string | null): Promise<CloudSession | null> {
      if (!token || !opaque.test(token)) return null;
      const digest = derive('sigil-cloud-session-v1', token);
      const record = await repository.find(digest);
      const time = now();
      if (!record || !uuid.test(record.accountId) ||
          ![record.authenticatedAt, record.issuedAt, record.expiresAt].every(Number.isSafeInteger) ||
          record.authenticatedAt < 0 || record.authenticatedAt > record.issuedAt ||
          record.issuedAt > time || record.expiresAt <= time || record.expiresAt - record.issuedAt !== SESSION_MS) return null;
      return {...record, digest, csrfToken: derive('sigil-cloud-csrf-v1', token)};
    },
    canMutate(session: CloudSession, proof: string | undefined) {
      return !!proof && opaque.test(proof) &&
        timingSafeEqual(Buffer.from(session.csrfToken, 'ascii'), Buffer.from(proof, 'ascii'));
    },
    isRecent(session: CloudSession) {
      const age = now() - session.authenticatedAt;
      return age >= 0 && age <= RECENT_MS;
    },
    revoke(session: CloudSession) { return repository.revoke(session.digest); },
  };
}
