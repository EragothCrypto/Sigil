import assert from 'node:assert/strict';

const retained = '32000000-0000-4000-8000-000000000003';
const counts = `SELECT jsonb_build_array((SELECT count(*) FROM sigil_cloud.dfx_consents),
  (SELECT count(*) FROM sigil_cloud.dfx_snapshots),(SELECT count(*) FROM sigil_cloud.dfx_history_evidence),
  (SELECT count(*) FROM sigil_cloud.dfx_current_edges))`;
export const dfxRestore = {
  resetSql: 'DELETE FROM sigil_cloud.dfx_consents;',
  seed(sql) {
    sql(`UPDATE sigil_cloud.watches SET chain='solana:mainnet-beta',address=repeat('1',32) WHERE id='${retained}';
      INSERT INTO sigil_cloud.dfx_consents(watch_id,include_history,last_account_slot) VALUES ('${retained}',true,475000003);
      INSERT INTO sigil_cloud.dfx_snapshots(watch_id,account_slot,deployment_slot,anchor_slot,deployment_read_slot,
        state,balance_raw,frozen_raw,account_count,history_coverage)
      VALUES ('${retained}',475000003,451496928,475000001,475000002,'current_position',5,0,1,'bounded');
      INSERT INTO sigil_cloud.dfx_current_edges(watch_id,account_slot) VALUES ('${retained}',475000003);
      INSERT INTO sigil_cloud.dfx_history_evidence VALUES ('${retained}',475000003,repeat('2',87),475000002,'top_level');`,
    'seed synthetic opted-in DFX state before dump');
  },
  verifyBeforeReplay(sql) {
    assert.deepEqual(JSON.parse(sql(counts,'verify failed recovery did not partly erase DFX state')), [1,1,1,1]);
  },
  verifyAfterReplay(sql) {
    assert.deepEqual(JSON.parse(sql(counts,'verify DFX had no restored consent, evidence, edges or history')), [0,0,0,0]);
    assert.equal(sql(`SELECT count(*) FROM sigil_cloud.watches WHERE id='${retained}' AND chain='solana:mainnet-beta'`,
      'verify base watch retained'), '1');
    console.log('P14 native restore: base watch retained, DFX opt-in, snapshots, history and reverse edges cleared.');
  },
};
