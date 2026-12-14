import {scanEvmPermissions} from '../chains/evm/wallet-state.js';
import type {WalletLease} from './wallet-queue.js';
import {createWalletJobQueue} from './wallet-queue.js';

type Query = Parameters<typeof createWalletJobQueue>[0];

export function createLocalEvmWorker(query:Query,transport:typeof fetch) {
  const queue = createWalletJobQueue(query,{profile:'evm'});
  const run = async (lease:WalletLease) => {
    const target = await queue.authorizedEvmTarget(lease);
    if (!target) return 'skipped';
    const {rows} = await query(`
      UPDATE sigil_cloud.provider_budgets
      SET units=(CASE WHEN window_start<=statement_timestamp()-interval '1 minute' THEN 0 ELSE units END)+24,
          window_start=CASE WHEN window_start<=statement_timestamp()-interval '1 minute' THEN statement_timestamp() ELSE window_start END
      WHERE profile='evm-staging' AND enabled AND coalesce(blocked_until<=statement_timestamp(),true)
        AND (CASE WHEN window_start<=statement_timestamp()-interval '1 minute' THEN 0 ELSE units END)+24<=unit_cap
      RETURNING profile
    `);
    if (!rows.length) return await queue.deferForProvider(lease) ? 'deferred' : 'skipped';
    let rateLimited = false;
    try {
      const report = await scanEvmPermissions({chain:'eip155:1',wallet:target.wallet},{
        history:target.history,
        transport:async (url,init) => {
          if (rateLimited) throw new Error('evm_provider_deferred');
          const {rows:[permit]} = await query(`
            SELECT profile FROM sigil_cloud.provider_budgets WHERE profile='evm-staging' AND enabled
            AND coalesce(blocked_until<=statement_timestamp(),true)
          `);
          init?.signal?.throwIfAborted();
          if (!permit) throw new Error('evm_provider_paused');
          const response = await transport(url,init);
          if (response.status===429) {
            rateLimited = true;
            await response.body?.cancel().catch(()=>{});
            await query(`
              UPDATE sigil_cloud.provider_budgets
              SET blocked_until=greatest(blocked_until,clock_timestamp()+interval '1 minute')
              WHERE profile='evm-staging'
            `);
            throw new Error('evm_provider_deferred');
          }
          return response;
        },
      });
      if (rateLimited) return await queue.deferForProvider(lease) ? 'deferred' : 'skipped';
      if (!report.anchor) return await queue.fail(lease,'provider_unavailable') ? 'retry' : 'skipped';
      if (await queue.publishEvmSnapshot(lease,report)) return 'stored';
      return await queue.fail(lease,'incomplete_snapshot') ? 'retry' : 'skipped';
    } catch {return await queue.fail(lease,'worker_failed') ? 'retry' : 'skipped';}
  };
  return {queue,run};
}
