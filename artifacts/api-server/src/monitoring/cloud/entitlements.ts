import type { CloudWatchConnection } from './account-transaction.js';

type Version='local-entitlements-v1';
type Policy = {version:Version;state:'ready'|'expired';tier:'compact_test'|'expanded_test';walletLimit:number;intervalHours:number}
  | {version:Version;state:'unavailable';tier:null;walletLimit:null;intervalHours:null};
const missing:Policy={version:'local-entitlements-v1',state:'unavailable',tier:null,walletLimit:null,intervalHours:null};

export async function readLocalEntitlementPolicy(client:CloudWatchConnection):Promise<Policy> {
  const {rows:[row]} = await client.query<{policy:unknown}>('SELECT sigil_cloud.own_local_entitlements() AS policy');
  if (!row?.policy||typeof row.policy!=='object'||Array.isArray(row.policy)) return missing;
  const p=row.policy as Record<string,unknown>;
  if (p.version!=='local-entitlements-v1'||(p.state!=='ready'&&p.state!=='expired')||
      !((p.tier==='compact_test'&&p.walletLimit===3&&p.intervalHours===48)||
        (p.tier==='expanded_test'&&p.walletLimit===10&&p.intervalHours===24))||
      typeof p.walletLimit!=='number'||typeof p.intervalHours!=='number') return missing;
  return {version:p.version,state:p.state,tier:p.tier,walletLimit:p.walletLimit,intervalHours:p.intervalHours};
}
