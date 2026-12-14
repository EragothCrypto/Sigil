const database = 'sigil_p12_staging';
const workerRole = 'sigil_cloud_worker';
const countFields = ['queued', 'stored', 'deferred', 'retried', 'skipped', 'failed', 'correlations'];
const passLimit = 3;
const softWindowMs = 90_000;

export async function runBoundedPasses(runPass) {
  const start = performance.now();
  const counts = Object.fromEntries(countFields.map(key => [key, 0]));
  let passes = 0;
  let stopReason = 'pass_limit';
  while (passes < passLimit) {
    if (performance.now() - start >= softWindowMs) {stopReason = 'window_elapsed'; break;}
    const result = await runPass();
    passes++;
    for (const key of countFields) {
      if (!Number.isSafeInteger(result[key]) || result[key] < 0 || !Number.isSafeInteger(counts[key] + result[key])) {
        throw new Error('invalid_p12_pass_summary');
      }
      counts[key] += result[key];
    }
    if (!(result.queued || result.stored || result.correlations)) {stopReason = 'no_progress'; break;}
  }
  return {passes, stopReason, elapsedMs: Math.round(performance.now() - start), counts};
}

export function parseInvocation(args, env) {
  if (args.length !== 1 || args[0] !== '--once' || env.SIGIL_P12_MODE !== 'approved-isolated-staging') {
    throw new Error('p12_invocation_refused');
  }
  let url;
  try {
    url = new URL(env.SIGIL_P12_DATABASE_URL);
    if (url.protocol !== 'postgresql:' || !url.hostname || url.username !== workerRole || !url.password ||
        url.pathname !== '/' + database || url.hash || url.search !== '?sslmode=verify-full') throw new Error();
  } catch {throw new Error('invalid_p12_database');}
  return {databaseUrl: url.href, rpc: {origin: env.SIGIL_P12_RPC_ORIGIN, endpoint: env.SIGIL_P12_RPC_ENDPOINT}};
}

export async function readPostRun(query) {
  const {rows: [state]} = await query(`
    SELECT c.enabled AS "cadenceEnabled", p.enabled AS "providerEnabled",
      coalesce(p.blocked_until>statement_timestamp(),false) AS "coolingDown", jobs.*
    FROM sigil_cloud.staging_monitor_cadence c JOIN sigil_cloud.provider_budgets p USING (profile)
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE j.state='queued' AND j.due_at<=statement_timestamp())::int AS ready,
        count(*) FILTER (WHERE j.state='queued' AND j.due_at>statement_timestamp())::int AS delayed,
        count(*) FILTER (WHERE j.state='leased' AND j.lease_until>statement_timestamp())::int AS leased,
        count(*) FILTER (WHERE j.state='leased' AND j.lease_until<=statement_timestamp())::int AS expired,
        count(*) FILTER (WHERE j.state='dead')::int AS dead
      FROM sigil_cloud.staging_cadence_cohort() cohort JOIN sigil_cloud.wallet_jobs j USING (watch_id)
    ) jobs WHERE c.profile='solana-staging'`);
  const flags = ['cadenceEnabled', 'providerEnabled', 'coolingDown'];
  const totals = ['ready', 'delayed', 'leased', 'expired', 'dead'];
  if (!flags.every(field => typeof state?.[field] === 'boolean') ||
      !totals.every(field => Number.isSafeInteger(state?.[field]) && state[field] >= 0 && state[field] <= 100)) {
    throw new Error('invalid_p12_queue_summary');
  }
  return Object.fromEntries([...flags, ...totals].map(field => [field, state[field]]));
}

export async function runInvocation(config, {openPool, createTransport, createPass}) {
  const transport = createTransport(config.rpc);
  const pool = openPool(config.databaseUrl);
  try {
    const {rows: [actual]} = await pool.query(`SELECT current_database() AS database, current_user AS role, session_user AS login,
      r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication AS privileged
      FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`);
    if (actual?.database !== database || actual.role !== workerRole || actual.login !== workerRole || actual.privileged !== false) {
      throw new Error('p12_database_identity_refused');
    }
    const now = Date.now();
    const result = await runBoundedPasses(createPass(() => pool.connect(), transport, () => now));
    const postRun = await readPostRun(statement => pool.query(statement));
    return {kind: 'p12_staging_pass_returned', generation: String(Math.floor(now / 86_400_000)), ...result, postRun};
  } finally {await pool.end();}
}
