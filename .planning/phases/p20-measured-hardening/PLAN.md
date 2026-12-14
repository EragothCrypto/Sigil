# P20: Local load and failure baseline

## First checkpoint

Reuse the existing loopback PostgreSQL pilot at 100 synthetic wallets. Record the run environment, queue-to-snapshot latency, simulated provider units, queue query plan, and pause/restart and opt-out behavior. The result is a baseline for this test machine, not a production throughput or cost claim.

**2026-12-08: passed.** Reproduce with `node scripts/verify-p11-cloud-postgres.mjs --pilot`. Windows Docker Desktop, disposable loopback PostgreSQL 16 Alpine image `sha256:1d5b02d3a9941fbd52437db4107f8c52d6297dac553ca1e5c299ebb3756b4857`, local worktree based on `90410f3` with uncommitted phase work. No live provider used.

- 100 wallet snapshots, 300 simulated RPC units, two fresh workers after process termination. First-generation drain/verification: 3,377 ms. Queue-to-snapshot p50/p95/max: 3,216 / 3,452 / 3,475 ms.
- Claim plan for a batch of five: 1.107 ms, 262 shared buffer hits, zero shared buffer reads. This is one local plan, not an SLO.
- Duplicate daily triggers fenced; no new claims or late snapshot publication while paused. Next synthetic UTC generation completed the remaining 99 watches; the opted-out watch stayed off. Existing provider-budget fixture also passed 429 cooldown and retry-neutral deferral.

## 1,000-wallet local acceptance

**2026-12-08: passed twice.** Same PostgreSQL image and worktree base as above, Node 24.22.0. The Docker verifier clones a dedicated disposable database and changes only its synthetic cohort constraint to 1,000. It checks that the original 100-entry constraint has the same definition before and after the test. The 1,000 watches are split across 20 synthetic tenants; two local worker instances process batches of five through the existing queue, admission, decoder and snapshot path. The provider is an in-memory RPC fixture with no outbound requests. The size of an individual budget window remains unchanged; the harness advances its clock explicitly rather than waiting ten real minutes.

| Metric | Run alongside regression | Isolated repeat |
|---|---:|---:|
| Drain plus per-window checks | 21,901 ms | 15,471 ms |
| Queue-to-snapshot p50 / p95 / max | 8,708 / 21,944 / 22,812 ms | 9,619 / 16,082 / 16,522 ms |
| Rolled-back claim plan, batch of five | 3.135 ms | 3.319 ms |
| Synthetic budget units reserved through first generation | 3,003 | 3,003 |
| Actual calls into synthetic transport through first generation | 3,001 | 3,001 |

Queue latency starts before the first tick in database time; deferral does not reset its measurement. The claim plan touched 3,100 shared buffers with zero disk-buffer reads in both runs and used a bitmap heap scan plus the primary-key index. The ready backlog reached 1,000, dropped to 999 with one abandoned lease and to 998 with two deferred jobs during cooldown. It then dropped by 100 each budget window to zero, with 1,000 completed jobs and exactly one published revision per wallet. The 429 cost one transport request but retained the three reserved units. Post-drain stale-source and restore tests sent six additional fixture requests.

### Failure and recovery evidence

- The harness terminated a real child process after a claim. A new worker recovered the expired lease; the abandoned fence could not act again. The pause refused new claims, target authorization and late publication; no acquisition was dispatched while paused.
- A simulated 429 put the shared provider into cooldown. A second worker made no transport request and deferred without consuming a retry. The backlog drained after the synthetic cooldown elapsed.
- One synthetic delegate rule produced one matched finding. The next-generation provider returned an empty account list at a lower finalized slot; no replacement snapshot or new finding was written. Once the earlier snapshot aged out, the rule required a recheck, while the recorded match stayed in history.
- Native backup captured all 1,000 queued or leased jobs of the next generation. The app refused a foreign opt-out, removed one consenting watch, erased a distinct 50-watch account, and let another tenant finish an in-flight scan. Another tenant's stored watch and snapshot data stayed unchanged in the source.
- Native restore ran with all runtime connections closed. The pre-deletion image contained both subjects and the old active queue. Replayed markers twice, rejected an incomplete manifest, retained 949 remaining watch entries (including byte-equivalent independent tenant watch rows), and left no reactivated jobs, cohort, stale snapshots or outbound work. Normal restore behavior invalidates derived monitoring data globally; it does not re-enroll unaffected tenants.

### Reproduce and release boundary

```powershell
node scripts/verify-p11-cloud-postgres.mjs --p20-load
pnpm test:baseline
```

Requires Docker and the already installed PostgreSQL image; no wallet, provider key, host upgrade or production data. The load command reports aggregate observations and removes its temporary PostgreSQL container. Full baseline passed (616 Node tests plus four TypeScript scripts); syntax and whitespace checks passed. Only test harness and planning files changed.

No measured bottleneck justified code or schema tuning for this local target. Do not extrapolate these timings to real RPC latency or a scheduled service. No 10,000- or 100,000-wallet run without a justified target. Local P20 is accepted; production remains a separate NO_GO decision subject to applicable release gates.
