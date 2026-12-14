# P15 EVM Migration Into Unified Exposure

Local staging accepted at EUR 0. Ethereum Mainnet ERC-20, narrowly reviewed ERC-721/1155 rights, chain-scoped incident attribution and EIP-1967 observations. Permit2 is a separate unsupported capability. No production deploy, application write RPC, signing, wallet connection, legacy score change or paid infrastructure. Only the isolated Anvil verifier sends local test transactions.

## Acceptance Checklist

1. [x] Bounded finalized log discovery with exact chain/owner filter, canonical log ordering, duplicate/conflict detection, explicit windows/cursor and gaps. Events are candidates only.
2. [x] Read balances and remaining ERC-20 allowances against an exact canonical block. Verify supported interfaces, finite/full-range/consumed/revoked allowances and nonstandard/RPC failures. Zero balance is not zero allowance; raw units are not valuation.
3. [x] Implement ERC-721 token and ERC-721/1155 operator scope separately, including transfer invalidation, interface/ownership checks and unsupported Permit2 semantics. Never merge token types based on event topic alone.
4. [x] Admit only exact chain-scoped reviewed entities and source-backed threats. Report EIP-1967 upgrade observations separately, without treating an implementation change as malicious.
5. [x] Connect shared exposure statuses and opted-in staging data lifecycle without duplicating EVM-only storage or replacing the legacy approval path. Cover cursor/reorg fencing, tenant isolation, export, erasure and restore.
6. [x] Verify flagged API/client and browser flows, rollback, old monitor imports, Aave/Euler analysis preservation, controlled test-chain allowance/revoke and synthetic/live read regressions. Record limitations and any release gates separately.

## Evidence Rules

- [ERC-20](https://eips.ethereum.org/EIPS/eip-20) distinguishes an Approval event from the remaining allowance returned by the contract. Log values do not prove any present right.
- [EIP-1898](https://eips.ethereum.org/EIPS/eip-1898) allows state calls pinned to a canonical block hash. No fallback to latest for a P15 current-right claim.
- [ERC-721](https://eips.ethereum.org/EIPS/eip-721) shares the Approval event signature but indexes the token ID. Approval and ApprovalForAll are not interchangeable. Operators require separately verified semantics.

The candidate/log and current-right paths will run alongside the existing legacy API. The stronger path is available only behind an explicit staging capability; incomplete discovery can never become an all-clear.

## Discovery Checkpoint

`permission-candidates.ts` recognizes ERC-20 Approval, indexed ERC-721 token Approval and the shared NFT operator candidate shape without assuming the emitter implements that interface. Canonically ordered position identities retain log provenance only, not event amounts or live-right labels. Wrong owners, malformed quantities, removed logs and contradictory hashes/order fail closed; duplicate identical rows do not create duplicate candidates. Up to four disjoint 512-block windows are scanned with a bounded 200-row page. A failed or saturated window stays visible; the continuation binds wallet and block hash/height, and a bounded empty window says nothing about older approvals. Discovery is connected to the finalized P15 report, not to production routing.

## Canonical RPC and Current ERC-20 Checkpoint

`permission-rpc.ts` uses one fixed public Mainnet RPC, verifies chain ID, and selects a finalized header no older than 45 minutes. Owner-only logs are bounded to 512-block windows. Allowance, balance and code use the selected hash with EIP-1898 canonicality; there is no fallback to latest, another endpoint, or an event value. A final same-height/hash/timestamp check is available for the integrating report. Reads are typed, byte-bounded, cancellable, and capped at 24 requests under a 20-second deadline.

The initial reviewed scope is canonical Ethereum WETH ([Uniswap deployment reference](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-ethereum-deployments)). A live read on chain 1 at finalized block 26564026 verified runtime hash `0xd0a06b12ac47863b5c7be4185c2deaad1c61557033f56c7d4ea74429cbb25e23` and an exact 32-byte allowance response at the identical block hash. The reader rejects arbitrary token interfaces rather than accepting a 32-byte selector response as proof of ERC-20 semantics. The exact uint256 maximum is labeled full range; the allowance/balance minimum is a raw arithmetic cap, not guaranteed spendability. Zero balance does not revoke a positive allowance.

The report connects discovery, reviewed code, current words and the final canonicality check. A continuation can reuse a still-fresh original finalized hash after the head advances; a changed hash invalidates the cursor. The final canonicality control has a reserved request. Positive rights and partial discovery can coexist; bounded no-match is not a wallet-wide result. The legacy approvals, analyzer score and production routing remain unchanged.

## Separate NFT Rights

Scoped Ethereum Mainnet controls at finalized block 26564058 verified the runtime fingerprints and ERC-165 true/false/standard probes for [Uniswap v3 NonfungiblePositionManager](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-ethereum-deployments) (ERC-721) and the [ENS Name Wrapper](https://docs.ens.domains/learn/deployments/#mainnet-ensv1) (ERC-1155). `nft-rights.ts` requires the reviewed runtime hash and strict ABI words. For ERC-721 token approval it checks `ownerOf` first, then reads `getApproved` only for a currently owned token. A transferred token is no longer the wallet's token-specific right; a reverted owner read remains unavailable. ERC-721 and ERC-1155 operator checks use exact `isApprovedForAll` without claiming collection balances or transfer effectiveness. Permit2 remains unsupported.

## Sourced Incident and Proxy Checkpoint

`sourced-evidence.ts` checks only WETH allowance to the chain-1 [old Sushi RouteProcessor2](https://etherscan.io/address/0x044b75f554b886a065b9567891e45c79542d7357) identified in [Sushi's postmortem](https://www.sushi.com/blog/routeprocessor2-post-mortem). The direct current read does not require or generate a historical log. A positive allowance requires both reviewed code fingerprints and a canonical finalized anchor. A zero is limited to this token and spender; a failure is unavailable. No claim is made about loss, exploitable routes or other tokens.

The [Aave V3 Ethereum Pool](https://aave.com/docs/aave-v3/markets/data) observer reads only the reviewed proxy's [ERC-1967 implementation slot](https://eips.ethereum.org/EIPS/eip-1967) and the pointed-to bytecode. Comparison rechecks the previous anchor and fences a changed hash, missing data or mismatched scope. Observed address or code changes do not imply malicious behavior, and changes between observations may be missed. The live smoke at finalized block 26571048 observed implementation `0x4295fe69b3e978eb511e4558b4407ad871612fcb`. At the same block the public `0x000000000000000000000000000000000000dead` control yielded WETH allowance zero for the reviewed pair. Positive, malformed, outage and proxy change cases are synthetic; no live positive victim claim was tested.

## Shared Staging Storage Checkpoint

`scripts/p15/001-evm-staging-storage.sql` adds a chain-discriminated anchor to the shared wallet snapshot and revision tables. The local EVM worker uses the same watch, cohort, lease, retry and budget tables, with a disabled-by-default EVM budget and a separately scoped acquisition function. It reserves 24 RPC requests per scan and pauses the cohort after an HTTP 429. Snapshot publication atomically acknowledges the matching lease; it rejects stale fences, lower heights and a different hash at the same height. A failed scan cannot publish a healthy snapshot. Explicitly enabled unified status and the existing owner export read from the same tables; opt-out cascades through current and historical evidence. EVM never enters the Solana delegate index or outbox.

Verified with synthetic identities and offline RPC in local PostgreSQL:

```powershell
$env:NODE_ENV = 'production'
node scripts/verify-p11-cloud-postgres.mjs --evm-store
node scripts/verify-p11-cloud-postgres.mjs --evm-restore
```

The store verifier covers opt-in, disabled profile, active lease, cross-chain acquisition refusal, owner-only export, old lease and replaced block refusal, degraded status and opt-out during an outstanding lease. P11–P13 regression verifiers also passed. The network-disabled restore preserves retained watch consent without reactivating the EVM provider or keeping old jobs, evidence or cohort membership. The API TypeScript check passed.

## Incremental and Flagged Read Checkpoint

`tracking.ts` advances the persisted anchor only through contiguous, bounded forward windows after revalidating the prior finalized hash. A gap or a saturated page stops advancement; a provider outage or changed prior anchor is not a clean result. The latest snapshot stores up to 64 candidate identities, not inferred permissions; supported candidates are re-read at the new finalized block. Truncated inventory remains partial. An opted-in Aave Pool address can persist a separate proxy observation; provider failure preserves the previous baseline only for future comparison, not as current evidence.

`002-evm-watch-read.sql` serves an owner-only projection via the explicit loopback `local_staging_v1` capability. It does not expose worker checkpoint metadata in the read view. Browser tests use a visibly labeled synthetic watch and exercise a scoped positive, zero, stale, unavailable and disabled-flag state at 1440, 390 and 320 px. The real PostgreSQL and loopback HTTP verifier also checks incremental continuation, fresh versus stale evidence, session/origin/ownership boundaries and opt-out. The existing analyzer and legacy approvals paths remain unchanged.

Browser verifier: `node scripts/verify-p11-cloud-browser.mjs` with local Chrome and Playwright (the desktop-bundled Node packages can be supplied via `NODE_PATH`). Screenshots: `tmp/p11-browser/p15-evm-{1440,390,320}.png`. The `--disabled` verifier made no private requests. The P15 PostgreSQL + HTTP test also proved account erasure removed retained revisions, invalidated other sessions and denied late worker writes while preserving the other tenant's snapshot.

## Final Local Acceptance

```powershell
# Only for the Windows test-chain verifier; no workspace manifest or lockfile change.
npm install --prefix ./tmp/p15-tools --no-package-lock --ignore-scripts --no-audit --no-fund @foundry-rs/anvil-win32-amd64@1.7.1
$env:NODE_ENV = 'production'
node scripts/p15/verify-evm-test-chain.mjs
node scripts/p15/verify-evm-golden.mjs
pnpm test:baseline
pnpm run build
node scripts/check-codegen.mjs
```

- The ephemeral Anvil node on 31337 verified approval 50, consumption to 35 without a new Approval log, exact uint256 maximum, and revocation to zero. The test transport translates the chain ID only after checking the local node's real ID. Logs and current reads use the actual EVM and pinned block hash; no public-chain transaction was sent.
- The legacy analyzer read actual public Mainnet transactions and receipts: Aave retains `supplyWithPermit` intent and raw amount 500000000 as current-only ABI evidence, not historical proxy certainty or a risk finding. Euler retains the exact historical attribution and an evidence-risk score of 80, not a claim of current exploitability. This focused regression does not use a paid metadata service or test hosted streaming/saving.
- The baseline passed 592 tests plus the separately invoked TypeScript compatibility suites, including old watchlist/monitor imports. Workspace build/typechecks and isolated OpenAPI codegen comparison passed. The build emitted non-blocking sourcemap and bundle-size warnings. The private Staging API does not change public OpenAPI.

**Release status: no production promotion.** The workspace advisory command used by CI (`pnpm audit --audit-level=low`) failed locally with 27 findings: 1 critical, 13 high, 10 moderate and 3 low. No waiver or ignore was added, and the P15 implementation added no runtime dependencies. Relevant inventory includes the Windows codegen dependency path [cross-spawn](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) and the [Express body-parser advisory](https://github.com/advisories/GHSA-27r3-jxmh-p828). Reachability and remediation are separate release work. Public enrollment, scheduling, external delivery and production config stay disabled, subject to P00/P11/P12 release gates and provider/privacy approval. The reviewed contracts, capped windows, one historical incident pair and one proxy observer are not wallet-wide exposure coverage.
