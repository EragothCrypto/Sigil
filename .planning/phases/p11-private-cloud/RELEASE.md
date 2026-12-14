# P11 Production Eligibility

Decision: **NO_GO for production**. The isolated staging result is not a deployment approval. Existing scanner, local watches and anonymous history are unchanged. No customer records, cloud jobs, notification sends, hosted IdP or production backups participated in staging.

## Data and Operational Boundaries

| Data | Staging behavior | Required before production |
| --- | --- | --- |
| Account and external identity link | Internal UUID, creation time, external issuer/subject and watch order. Self-erase removes the Sigil account. | Confirm IdP ownership, region, logs, subprocessors and identity erasure/export process. Erasing Sigil does not erase an IdP account. |
| Cloud watch and consent | Explicit versioned opt-in per wallet/chain; labels private. Removal deletes the watch; re-opt-in creates a new identity. | Approve retention and privacy notice for public address associations. Do not automatically upload local data or analytics. |
| Login attempts and sessions | Five-minute attempts and eight-hour sessions; expired rows are eligible for bounded cleanup. Restored attempts and sessions are invalidated. | Approve and observe scheduler/cleanup, review access logs and check revoked/expired credentials on the deployed configuration. |
| Recovery manifests and backups | Restore drill preserved opaque IDs and timestamps only in the manifest. Test dump and manifest were synthetic and temporary. | Set recovery horizon and access owners, retain authenticated completeness evidence outside the backup, document encrypted storage and generation/restore clocks. Do not expire markers while any retained backup can restore their data. |
| Provider/edge logs and operator identity | No new hosted recipients or external audit log in the fixture. The operator only sees staging status. | Approve actual log fields and schedules, enrollment/revocation and service owner. Document provider access/deletion and forbid secrets, raw session values and watch labels in diagnostics. |

## Gate Owners

| Gate | Evidence still required | Owner |
| --- | --- | --- |
| G02 account/private-report access | Candidate URL/revision and verified deployment isolation. Repeat tenant/role controls; retain the existing private saved-report and curated-case tests. | Sigil engineering; Kevin for deployment |
| G04 vendors and transfers | Agree actual IdP, database/backup locations, contracts, subprocessors, access and retention evidence for the release. | Kevin with provider contacts |
| G06 operational retention and backups | An authorized scheduled cleanup run; complete backup inventory and separately retained erasure markers; a reviewed provider restore with traffic closed until checked. | Sigil engineering; Kevin for operations |
| New cloud privacy review | Product notice, documented purpose and legal basis, profiling/impact screening, handling for data requests and signed approval of this actual scope. | Kevin as release owner with qualified review |

These are open gates, not implementation permissions or legal conclusions. Do not deploy this fixture or convert a synthetic rehearsal into production evidence. Before P12 can run any scheduled collection or sends, it must enforce durable authorization at processing time and cancel or invalidate queued work on watch removal, account erasure and restore. There is no queue to cancel in P11.

See the [staging acceptance and restore drill](PLAN.md) and [existing post-Colosseum gate ownership](../../../docs/sigil-post-colosseum-baseline.md).
