import assert from 'node:assert/strict';

const counts = `SELECT jsonb_build_array((SELECT count(*) FROM sigil_cloud.inbox_opt_ins),
  (SELECT count(*) FROM sigil_cloud.inbox_items), (SELECT count(*) FROM sigil_cloud.inbox_outbox_handled),
  (SELECT count(*) FROM sigil_cloud.delivery_rehearsal_jobs), (SELECT count(*) FROM sigil_cloud.delivery_rehearsal_attempts))`;

export function inboxRestore(monitoring) {
  return {
    // Run after the existing P12 offline access guard in the same replay transaction.
    resetSql: `${monitoring.resetSql}\nDELETE FROM sigil_cloud.inbox_opt_ins;`,
    seed(sql) {
      monitoring.seed(sql);
      sql(`INSERT INTO sigil_cloud.inbox_opt_ins(watch_id) SELECT watch_id FROM sigil_cloud.wallet_jobs;
        INSERT INTO sigil_cloud.inbox_items(watch_id,cluster,threat_id,version,kind,observed_at,acknowledged_at)
          SELECT watch_id,cluster,threat_id,version,'match_observed',created_at,clock_timestamp()
          FROM sigil_cloud.delegate_exposure_outbox;
        INSERT INTO sigil_cloud.inbox_outbox_handled(watch_id,cluster,threat_id,version)
          SELECT watch_id,cluster,threat_id,version FROM sigil_cloud.delegate_exposure_outbox;
        INSERT INTO sigil_cloud.delivery_rehearsal_jobs(watch_id,threat_id,version,due_at,expires_at)
          SELECT watch_id,threat_id,version,clock_timestamp(),clock_timestamp()+interval '1 day' FROM sigil_cloud.inbox_items;
        SELECT job_id FROM sigil_cloud.claim_delivery_rehearsal();`, 'seed three synthetic opted-in inboxes and one claimed attempt');
    },
    verifyBeforeReplay(sql, replay) {
      monitoring.verifyBeforeReplay(sql, replay);
      assert.deepEqual(JSON.parse(sql(counts, 'verify failed replay preserved inbox state transactionally')), [3,3,3,3,1]);
    },
    verifyAfterReplay(sql) {
      monitoring.verifyAfterReplay(sql);
      assert.deepEqual(JSON.parse(sql(counts, 'ensure old inbox and rehearsal state cannot resume')), [0,0,0,0,0]);
      console.log('P13 native restore: inbox consent, notices, consumed events and rehearsal attempts cleared; repeat replay stayed inert.');
    },
  };
}
