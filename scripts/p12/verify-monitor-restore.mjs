import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const kept = '32000000-0000-4000-8000-000000000003';
const counts = `SELECT jsonb_build_array(
  (SELECT count(*) FROM sigil_cloud.wallet_jobs),
  (SELECT count(*) FROM sigil_cloud.wallet_snapshots),
  (SELECT count(*) FROM sigil_cloud.delegate_exposure_versions),
  (SELECT count(*) FROM sigil_cloud.delegate_exposure_outbox),
  (SELECT count(*) FROM sigil_cloud.delegate_correlation_work),
  (SELECT count(*) FROM sigil_cloud.delegate_snapshot_inbox),
  (SELECT count(*) FROM sigil_cloud.delegate_fanout_cursors WHERE NOT done),
  (SELECT enabled FROM sigil_cloud.provider_budgets),
  (SELECT units FROM sigil_cloud.provider_budgets),
  (SELECT count(*) FROM sigil_cloud.monitor_worker_health),
  (SELECT count(*) FROM sigil_cloud.monitor_source_health),
  (SELECT enabled FROM sigil_cloud.staging_monitor_cadence),
  (SELECT count(*) FROM sigil_cloud.staging_monitor_cohort)
)`;

export const monitoringRestore = {
  resetSql: readFileSync(new URL('./monitor-restore-reset.sql', import.meta.url), 'utf8'),
  seed(sql) {
    sql(`
      UPDATE sigil_cloud.watches SET chain='solana:devnet', address=CASE id
        WHEN '32000000-0000-4000-8000-000000000001' THEN '11111111111111111111111111111111'
        WHEN '32000000-0000-4000-8000-000000000002' THEN 'So11111111111111111111111111111111111111112'
        ELSE 'Vote111111111111111111111111111111111111111' END
      WHERE id IN ('32000000-0000-4000-8000-000000000001','32000000-0000-4000-8000-000000000002','${kept}');
      INSERT INTO sigil_cloud.wallet_jobs(watch_id,state,lease_until,fence,attempts,generation)
        SELECT id,'leased',clock_timestamp()+interval '5 minutes',3,1,2
        FROM sigil_cloud.watches WHERE chain='solana:devnet';
      INSERT INTO sigil_cloud.wallet_snapshots(watch_id,fence,legacy_slot,token2022_slot,captured_at,evidence,cluster)
        SELECT watch_id,2,500,501,clock_timestamp(),'{"version":"solana-ordinary-delegates-v1","delegates":[]}','devnet'
        FROM sigil_cloud.wallet_jobs;
      INSERT INTO sigil_cloud.delegate_threat_revisions VALUES
        ('devnet','synthetic-restore',1,'confirmed',ARRAY[]::text[],ARRAY['11111111111111111111111111111111']);
      INSERT INTO sigil_cloud.delegate_threat_heads VALUES ('devnet','synthetic-restore',1);
      INSERT INTO sigil_cloud.delegate_fanout_cursors(cluster,threat_id,sequence) VALUES ('devnet','synthetic-restore',1);
      INSERT INTO sigil_cloud.delegate_exposure_heads(watch_id,cluster,threat_id,revision,snapshot_fence,status)
        SELECT watch_id,'devnet','synthetic-restore',1,2,'matched' FROM sigil_cloud.wallet_snapshots;
      INSERT INTO sigil_cloud.delegate_exposure_versions(watch_id,cluster,threat_id,revision,snapshot_fence,status,matches,version)
        SELECT watch_id,cluster,threat_id,revision,2,'matched','[]',1 FROM sigil_cloud.delegate_exposure_heads;
      INSERT INTO sigil_cloud.delegate_exposure_outbox(watch_id,cluster,threat_id,revision,version,event_kind)
        SELECT watch_id,cluster,threat_id,revision,1,'opened' FROM sigil_cloud.delegate_exposure_heads;
      INSERT INTO sigil_cloud.delegate_correlation_work(watch_id,cluster,threat_id,sequence,requested_fence)
        SELECT watch_id,cluster,threat_id,revision,2 FROM sigil_cloud.delegate_exposure_heads;
      INSERT INTO sigil_cloud.delegate_snapshot_inbox(watch_id,snapshot_fence)
        SELECT watch_id,2 FROM sigil_cloud.wallet_snapshots;
      UPDATE sigil_cloud.provider_budgets SET enabled=true,units=9;
      INSERT INTO sigil_cloud.monitor_worker_health VALUES ('solana-staging',clock_timestamp());
      INSERT INTO sigil_cloud.monitor_source_health(cluster,highest_slot,verified_at,progressed_at)
        VALUES ('devnet',500,clock_timestamp(),clock_timestamp());
      UPDATE sigil_cloud.staging_monitor_cadence SET enabled=true;
      INSERT INTO sigil_cloud.staging_monitor_cohort(position,watch_id)
        SELECT row_number() OVER (ORDER BY watch_id), watch_id FROM sigil_cloud.wallet_jobs;
    `, 'seed synthetic active monitoring before dump');
  },
  verifyBeforeReplay(sql, replay) {
    assert.deepEqual(JSON.parse(sql(counts, 'check P12 replay rollback restored all rows and budget')), [3,3,3,3,3,3,1,true,9,1,1,true,3]);
    sql('GRANT CONNECT ON DATABASE sigil_p11_restored TO sigil_cloud_worker', 'test independent worker access guard');
    assert.throws(replay, /monitoring runtime roles must be closed/);
    sql('REVOKE CONNECT ON DATABASE sigil_p11_restored FROM sigil_cloud_worker', 'close worker before offline replay');
  },
  verifyAfterReplay(sql) {
    assert.deepEqual(JSON.parse(sql(counts, 'check restored work, findings and provider are inert')), [0,0,0,0,0,0,0,false,9,0,0,false,0]);
    assert.equal(sql(`SELECT count(*) FROM sigil_cloud.watches WHERE id='${kept}' AND chain='solana:devnet'`,
      'preserve retained wallet consent without resuming jobs'), '1');
    assert.equal(sql("SELECT count(*) FROM sigil_cloud.delegate_threat_revisions WHERE threat_id='synthetic-restore'",
      'preserve reviewed revision audit record'), '1');
    console.log('P12 native restore: isolated worker-role guard, atomic replay, stale jobs/findings/outbox cleared, retained consent preserved and provider paused.');
  },
};
