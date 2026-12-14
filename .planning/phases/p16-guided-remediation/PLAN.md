# P16 Guided Remediation

Approved scope: local staging only, no Mainnet revocation, no deployment, no wallet test required from the operator. Existing scanners stay read-only and do not require a wallet connection.

1. [x] Review-only guidance on finalized SPL and reviewed WETH evidence. Aged, unsupported, Permit2 and synthetic findings cannot enable a scoped handoff.
2. [x] Prepare one ordinary canonical SPL revoke and then one canonical WETH approve-zero on isolated test chains. Bind all identities, finalized observation and expiration; reject any extra intent. Wallet-side handoff is opt-in and gated, not a server execution API.
3. [x] Independently verify the same permission on finalized post-action state. Pending/reverted/unavailable or scope mismatch cannot mark the original right removed.

## Trust and Rollback

- Fixed outbound documentation links only; do not prefill addresses, callbacks, calldata or queries on a third-party site. These links are references, not signatures or transaction authorization.
- A new preparation must read state again; never turn a snapshot, cached permission or incident attribution into permission to generate an action. Compare the user's connected signer and network against independently scoped state.
- Solana: use the installed official legacy SPL builder, check only the ordinary owner-authorized single-instruction path, and decode the output independently. Unsupported owners, token programs/authorities and unverified program identity stay manual.
- EVM: require the exact reviewed WETH runtime on the pinned block; no proxies, user-supplied ABI or additional instruction, selector, recipient or value. Test cutoff, mismatched signer/network, stale evidence and payload tampering.
- No keys, seed phrases, persistent delegated authority, automatic signing or broadcast. After submission, use only a supported finalized state read to attest the scoped permission. No wallet-wide claim or guarantee of effects. Keep templates separately disableable.

## Review Guidance Verification

The existing Solana permission view requires fresh, finalized ordinary legacy SPL evidence before showing the fixed Solana developer reference. Synthetic, unsupported and aged reports remain manual-only. The flagged EVM watch view shows the exact old Sushi spender and a fixed Revoke.cash guide for a verified positive WETH allowance, or offers that guide for another supported positive WETH allowance. It does not forward the wallet, spender, token, or any transaction parameters. Permit2 remains a separate unsupported capability.

`node --test artifacts/sigil/evm-remediation.test.cjs artifacts/sigil/solana-actions.test.cjs` passed (eight tests). Web typecheck and build passed. Local Chrome: `node scripts/verify-p11-cloud-browser.mjs` passed at 1440/390/320 px including disappearance on stale EVM evidence; `node scripts/verify-solana-comparison.mjs` passed at 1440/390 px including the real-shaped fixture and synthetic-example exclusion. Neither browser run used a live wallet or transaction.

## Isolated SPL Checkpoint

`actions/spl-revoke.ts` currently admits only `solana:localnet`, an explicitly reviewed test-chain identity, and an initialized, non-native ordinary legacy SPL token account with the exact current owner, mint, delegate and delegated amount. It re-reads those identities at or beyond the prior observed slot. It validates canonical token/account bytes and matching reviewed executable code; for a ProgramData deployment it requires a matching pointer, no upgrade authority and the exact code hash. An on-curve, system-owned owner must be the proposed wallet signer. Preparation has a 60-second handoff expiry and contains one allowlisted instruction, no wallet secret. The finalized verifier requires a matching receipt, then independently reads the original account at or after inclusion and requires both no delegate and zero delegated amount.

The offline LiteSVM integration executes the exact preparation using ephemeral test-only signers, independently decodes the serialized transaction message, checks pending before execution and checks scope after execution. It proves real SPL VM behavior, not stake-weighted/public-cluster finality. It observed the delegate cleared and token balance unchanged. This harness is not an application route or user wallet handoff.

```powershell
npm install --prefix ./tmp/p16-tools --no-package-lock --ignore-scripts --no-audit --no-fund --os linux --cpu x64 --libc glibc litesvm@1.6.3
docker pull node:24.14.0-bookworm-slim
node scripts/p16/build-spl-fixture.mjs
docker run --rm --network none --pull never --mount "type=bind,source=$($PWD.Path)\tmp\p16-tools,target=/qa,readonly" -w /qa node@sha256:d8e448a56fc63242f70026718378bd4b00f8c82e78d20eefb199224a4d8e33d8 node verify-spl.cjs
```

## Isolated WETH Checkpoint

`actions/weth-revoke.ts` prepares one zero-value call to the P15-reviewed WETH runtime for a single expected positive allowance. The local EVM reader accepts only an exact IPv4 loopback endpoint, verifies chain 31337 and the configured genesis before probing, and binds code and allowance reads to canonical finalized block hashes. Unreviewed code, owner code, Permit2, changed allowance and stale/replaced anchors cannot prepare. The handoff can validate the exact signer/chain, destination, zero amount, no extra fields, and expiration. No public RPC write method or application action route is installed.

The local Anvil verifier loads fingerprint-checked WETH runtime via public read-only RPC, installs it only on a fresh isolated Anvil chain, and uses the Anvil-controlled test wallet to execute the exact payload. It observed pending before the transaction's block was finalized, then checked matching transaction, receipt, code, canonical block and an independent allowance read, yielding zero while the WETH balance stayed unchanged. Focused tests also reject port/origin variants, wrong genesis or chain, mismatched prior hash, invalid payloads and pending/reverted/unavailable evidence. No live wallet or production provider was used for signing.

```powershell
$env:NODE_ENV = 'production'
node --test artifacts/api-server/src/actions/*.test.cjs
node scripts/p15/verify-evm-test-chain.mjs --p16
```

## Local Acceptance and Release Boundary

- The detached loopback server and interface under `scripts/p16/` are separate from the public application. They require a one-use, two-minute bootstrap; the subsequent expiring bearer, preparation and submission reference are in memory. The API requires loopback/Host checks, enforces Origin for mutations, and exposes no signer or broadcaster. Turning off the controller prevents further handoffs and reads. It cannot recall a request already received by a wallet or invalidate a separately signed transaction.
- Review shows exact permission and finalized evidence without exposing a transaction. The explicit second click checks the same reviewed anchor and a fresh permission again, verifies the dedicated test-wallet adapter's signer, genesis and finalized checkpoint, validates the payload and opens its separate review step. There is deliberately no generic injected-wallet fallback. Solana verifies the exact unsigned transaction in the browser, then verifies the Ed25519 signature and message hash of the finalized wire receipt before the independent account read. EVM independently verifies the exact matching transaction and scoped zero allowance, without claiming that the UI action caused the change.
- `node scripts/p16/verify-remediation-browser.mjs` passed both protocols at 1440/390 px: correct wallet, wrong wallet, changed scope, no implicit or extra prompt, pending and verified states, single-use bootstrap, wrong/missing Origin with a valid session, and flag rollback. Screenshots are in `tmp/p16-browser/`. These browser fixtures use synthetic evidence.
- `node scripts/p15/verify-evm-test-chain.mjs --p16-browser` used the same browser/controller against the actual authorized Anvil fixture. Separate wallet confirmation submitted once; explicit cancel and forced wallet-side expiry did not submit. It observed pending before mining, then zero via the independent finalized allowance read. The offline SPL VM fixture uses the same server preparation and local RPC receipt adapter, signs only with fresh fixture keys, verifies serialized message identity, executes the immutable SPL code and reads cleared state with unchanged balance. The VM's finality is a harness-controlled condition, not public-consensus evidence.
- Run the browser verifiers with `NODE_ENV=production` and local Chrome/Playwright (desktop bundle via `NODE_PATH` is supported). The focused browser decoder test `node --test scripts/p16-spl-wire.test.mjs` rejects additional instructions, wrong payer/blockhash and opcode substitution. The baseline, complete workspace build and public API codegen comparison passed.
- Independent static review confirmed no blocker for controlled fixture-only staging after pinning the second read to the reviewed checkpoint, adding independent SPL wire validation and receipt message binding, removing the generic provider path and introducing single-use launch auth. Follow-up review kept real-wallet approval/cancellation and chain identity validation as **release** gates; the stronger test uses only an independent fixture wallet. P16's local acceptance does not certify third-party wallet compatibility, public finality for Solana, production deployment, or broader revocation coverage. Existing production/security gates remain unchanged.
