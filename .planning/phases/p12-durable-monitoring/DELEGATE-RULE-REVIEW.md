# P12 Delegate Rule Review

Decision: **no live reviewed delegate rule admitted**. The supported predicate is current spendable legacy SPL token delegation to an exact attributed delegate on the same cluster. Historical interaction, a flagged address in another role, or absent provider evidence is insufficient.

## Source Dispositions

| Source | Disposition |
| --- | --- |
| [Solana: Approve Delegate](https://solana.com/docs/tokens/basics/approve-delegate) | Authoritative for ordinary SPL delegate semantics, not an incident attribution source. |
| [SlowMist Solana phishing report](https://slowmist.medium.com/beware-of-solana-phishing-attacks-wallet-owner-permissions-may-be-altered-708bbb30518e) | The cited incident changes account ownership rather than recording a legacy SPL token delegate. Keep the existing owner-specific registry entry in its own predicate. |
| [SolPhishHunter paper](https://arxiv.org/abs/2505.04094) and [author repository](https://github.com/liziwei1/SolPhishHunter) | Useful triage leads, not an exact reviewed approval scope. A dataset label is not evidence that an address is the delegate in a finalized legacy SPL approval for a published incident. No import or reuse rights assumed. |

This review did not establish a source-backed exact delegate case. It does not claim no such case exists. Do not promote the user-owned Devnet control or a synthetic test revision into a threat rule.

## Admission Record

Before signing a publication, a named reviewer must independently match the primary report to finalized on-chain references and record the precise cluster, legacy SPL token program, delegate role and full public address, scope, observed timing, and conflicting evidence. Merely matching a signer, program, recipient, or token-account owner is insufficient. Confirm display and redistribution rights. If attribution is later contradicted, review and sign a newer retraction; do not rewrite history or claim that a correction revoked an on-chain permission.

The detached publisher accepts an Ed25519-signed, bounded `sigil-reviewed-delegate-v1` payload from an explicitly configured trusted public key. A Mainnet revision, its review receipt and its fanout cursor commit in one transaction. Unsigned Mainnet input and incompatible predicates are rejected; the fixture path remains separate on Devnet. The database enforces receipt presence and shape; signature validation runs in the publisher, not PostgreSQL. The publisher role remains privileged and must not be issued to general applications or operators who bypass review. No signing key, public trust list, live import, upstream polling or production mount is provided by this work.

For a future hosted run, record the permitted runner and region, scheduler/operator identities and backup operator, approved endpoint and budget, actual metering, test cohort and review trust-key owner. First prove zero work while paused. Then verify a manual run and a real authorized daily trigger with auditable UTC generations, interruption recovery and minimized logs. Keep the provider and schedule off until those approvals exist. See [release gates](RELEASE.md).
