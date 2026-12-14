import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const retained='32000000-0000-4000-8000-000000000003';
const counts=`SELECT jsonb_build_array(
  (SELECT count(*) FROM sigil_cloud.wallet_jobs WHERE watch_id='${retained}'),
  (SELECT count(*) FROM sigil_cloud.wallet_snapshots WHERE evm_block IS NOT NULL),
  (SELECT count(*) FROM sigil_cloud.wallet_snapshot_revisions WHERE evm_block IS NOT NULL),
  (SELECT count(*) FROM sigil_cloud.staging_monitor_cohort),
  (SELECT enabled FROM sigil_cloud.provider_budgets WHERE profile='evm-staging'))`;

export const evmRestore = {
  resetSql:readFileSync(new URL('../p12/monitor-restore-reset.sql',import.meta.url),'utf8'),
  seed(sql) {
    sql(`UPDATE sigil_cloud.watches SET chain='eip155:1',address='0x'||repeat('7',40) WHERE id='${retained}';
      INSERT INTO sigil_cloud.wallet_jobs(watch_id,fence,attempts,state,generation) VALUES ('${retained}',1,1,'done',2);
      INSERT INTO sigil_cloud.wallet_snapshots(watch_id,fence,evm_block,evm_block_hash,captured_at,evidence)
      VALUES ('${retained}',1,123,'0x'||repeat('a',64),clock_timestamp(),'{"version":"evm-permissions-v2","status":"partial"}');
      INSERT INTO sigil_cloud.wallet_snapshot_revisions(watch_id,fence,generation,evm_block,evm_block_hash,captured_at,evidence)
      SELECT watch_id,fence,2,evm_block,evm_block_hash,captured_at,evidence FROM sigil_cloud.wallet_snapshots;
      INSERT INTO sigil_cloud.staging_monitor_cohort(position,watch_id) VALUES (100,'${retained}');
      UPDATE sigil_cloud.provider_budgets SET enabled=true WHERE profile='evm-staging';`,
    'seed synthetic EVM staging permission projection before backup');
  },
  verifyBeforeReplay(sql) {
    assert.deepEqual(JSON.parse(sql(counts,'verify failed recovery did not partly erase EVM state')),[1,1,1,1,true]);
  },
  verifyAfterReplay(sql) {
    assert.deepEqual(JSON.parse(sql(counts,'verify restored EVM acquisition and evidence are inert')),[0,0,0,0,false]);
    assert.equal(sql(`SELECT count(*) FROM sigil_cloud.watches WHERE id='${retained}' AND chain='eip155:1'`,
      'verify base EVM consent survives without reactivating monitoring'),'1');
    console.log('P15 native restore: retained watch consent is inert; old EVM jobs, snapshots, revisions and staging cohort were cleared.');
  },
};
