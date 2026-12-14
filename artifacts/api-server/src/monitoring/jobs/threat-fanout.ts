import { cloudAccountId as uuid, type ConnectCloud } from '../cloud/account-transaction.js';
import { validSolanaAddress, type SolanaCluster } from '../chains/solana/wallet-state.js';
import type { KeyObject } from 'node:crypto';
import { verifyReviewedDelegateRule, type DelegateReview, type SignedDelegateRule } from './reviewed-delegate-rule.js';

type RuleRevision = {
  id: string;
  cluster: SolanaCluster;
  sequence: string;
  state: 'confirmed' | 'retracted';
  delegates: readonly string[];
};
type Query = <T extends Record<string, unknown>>(sql: string, params: string[]) => Promise<{rows: T[]}>;
type Previous = {sequence: string; state: RuleRevision['state']; delegates: string[]; digest: string | null};

export function ruleKey(id: string, cluster: SolanaCluster, sequence: string) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || !['devnet','mainnet-beta'].includes(cluster) ||
      typeof sequence !== 'string' || !/^[1-9][0-9]{0,18}$/.test(sequence) ||
      BigInt(sequence) > 9223372036854775807n) throw new Error('invalid_delegate_rule_key');
  return [cluster, id, sequence];
}

// This factory is for the dedicated publisher, never a wallet-facing route.
export function createThreatFanout(connectPublisher: ConnectCloud, readCandidates: Query,
  reviewKeys: ReadonlyMap<string, KeyObject> = new Map()) {
    async function accept(revision: RuleRevision, review?: DelegateReview) {
      const key = ruleKey(revision.id, revision.cluster, revision.sequence);
      if ((revision.cluster === 'mainnet-beta') !== Boolean(review)) throw new Error('delegate_review_required');
      if (!['confirmed','retracted'].includes(revision.state) || !Array.isArray(revision.delegates) ||
          revision.delegates.length > 100 || revision.delegates.some(delegate => !validSolanaAddress(delegate)) ||
          (revision.state === 'confirmed') !== (revision.delegates.length > 0)) throw new Error('invalid_delegate_rule_scope');
      const next = [...new Set(revision.delegates)].sort();
      const publisher = await connectPublisher();
      let discard = false;
      try {
        await publisher.query('BEGIN');
        await publisher.query("SET LOCAL statement_timeout = '5s'");
        await publisher.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1204))', [revision.cluster + ':' + revision.id]);
        const {rows: [previous]} = await publisher.query<Previous>(`
          SELECT sequence::text, state, new_scope AS delegates, review->>'digest' AS digest
          FROM sigil_cloud.delegate_threat_heads h
          JOIN sigil_cloud.delegate_threat_revisions r USING (cluster, threat_id, sequence)
          WHERE cluster = $1 AND threat_id = $2
        `, key.slice(0, 2));
        if (previous && BigInt(previous.sequence) >= BigInt(revision.sequence)) {
          if (previous.sequence === revision.sequence &&
              (previous.state !== revision.state || JSON.stringify(previous.delegates) !== JSON.stringify(next) ||
                previous.digest !== (review?.digest ?? null))) {
            throw new Error('conflicting_delegate_rule_revision');
          }
          await publisher.query('COMMIT');
          return false;
        }
        await publisher.query(`
          INSERT INTO sigil_cloud.delegate_threat_revisions (cluster, threat_id, sequence, state, old_scope, new_scope,review)
          VALUES ($1,$2,$3,$4, ARRAY(SELECT jsonb_array_elements_text($5::jsonb)), ARRAY(SELECT jsonb_array_elements_text($6::jsonb)),
            NULLIF($7,'')::jsonb)
        `, [...key, revision.state, JSON.stringify(previous?.delegates ?? []), JSON.stringify(next), review ? JSON.stringify(review) : '']);
        await publisher.query(`
          INSERT INTO sigil_cloud.delegate_threat_heads (cluster, threat_id, sequence) VALUES ($1,$2,$3)
          ON CONFLICT (cluster, threat_id) DO UPDATE SET sequence = excluded.sequence
        `, key);
        await publisher.query('INSERT INTO sigil_cloud.delegate_fanout_cursors (cluster, threat_id, sequence) VALUES ($1,$2,$3)', key);
        await publisher.query('COMMIT');
        return true;
      } catch (error) {
        try {await publisher.query('ROLLBACK');} catch {discard = true;}
        throw error;
      } finally {publisher.release(discard);}
    }
  return {
    accept: (revision: RuleRevision) => accept(revision),
    async acceptReviewed(envelope: SignedDelegateRule) {
      const {revision, review} = verifyReviewedDelegateRule(envelope, reviewKeys);
      return accept(revision, review);
    },
    nextPage(id: string, cluster: SolanaCluster, sequence: string, after: string | null, limit: number) {
      return readThreatCandidatePage(readCandidates, ruleKey(id, cluster, sequence), after, limit);
    },
  };
}

export async function readThreatCandidatePage(readCandidates: Query, key: string[], after: string | null, limit: number) {
      if ((after !== null && (typeof after !== 'string' || !uuid.test(after))) ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new Error('invalid_delegate_candidate_page');
      const {rows} = await readCandidates<{watchId: string}>(`
        WITH current AS MATERIALIZED (
          SELECT r.cluster, r.threat_id, r.old_scope, r.new_scope
          FROM sigil_cloud.delegate_threat_heads h JOIN sigil_cloud.delegate_threat_revisions r USING (cluster, threat_id, sequence)
          WHERE cluster = $1 AND threat_id = $2 AND sequence = $3
        ), candidates AS (
          SELECT hit.watch_id FROM current r
          CROSS JOIN LATERAL (SELECT DISTINCT unnest(r.old_scope || r.new_scope) AS entity) AS scope
          CROSS JOIN LATERAL (
            SELECT e.watch_id FROM sigil_cloud.wallet_delegate_edges e
            WHERE e.cluster = r.cluster AND e.delegate = scope.entity AND e.watch_id > $4
            ORDER BY e.watch_id LIMIT $5
          ) AS hit
          UNION
          SELECT prior.watch_id FROM current r CROSS JOIN LATERAL (
            SELECT e.watch_id FROM sigil_cloud.delegate_exposure_heads e
            WHERE e.cluster = r.cluster AND e.threat_id = r.threat_id AND e.watch_id > $4
            ORDER BY e.watch_id LIMIT $5
          ) AS prior
        )
        SELECT watch_id AS "watchId" FROM candidates ORDER BY watch_id LIMIT $5
      `, [...key, after ?? '00000000-0000-0000-0000-000000000000', String(limit)]);
      return rows.map(row => row.watchId);
}
