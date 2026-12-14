# P17 Evidence-Grounded Assistant

Approved scope: local, deterministic, four fixed questions. No vendor, model, chat, persistence, cost, deployment or new API. The monitor remains the source of the decision.

## Local Acceptance Checklist

1. Four fixed questions: why this finding, what changed, permission capability, and review next step.
2. Limit input to accepted evidence in the displayed Solana report or existing authorized P15 watch view. Relate answers to the exact permission; provide local evidence references for supported claims.
3. Keep synthetic, stale, unavailable, unsupported, wrong-scope and noncomparable evidence distinct. Reject any non-preset question without echoing it.
4. No model context, new requests at question time, wallet interaction, risk/verdict mutation, chat tables or durable history. Loopback-only client flag defaults off.
5. Test answer contract, unsupported evidence, scoped comparisons, source navigation, off switch and existing monitor/browser regressions.

## Implementation and Limits

- `permission-assistant.ts` maps typed evidence to fixed text and references. No provider text, free-form prompt or user label participates in the policy. Only bounded slots/blocks and integer amounts are interpolated. No external URL can be supplied by an answer.
- Solana comparisons use the existing complete comparable legacy-SPL snapshots for the same wallet, cluster, mint and token account. Results report an observation, not the cause. The manual report and examples still work with the assistant off.
- EVM context comes from the existing P15 owner-scoped watch response after view validation and freshness checks. One finalized observation cannot prove a change. If a newer manually refreshed observation exists during the same mounted watch view, a reviewed WETH allowance can be compared only for the same watch, token and spender with strictly ordered distinct finalized anchors. These are two observed values: not a chain-wide replay, proof of why the amount changed, or proof of a revoke. There is no archive lookup, automatic refresh or persistence.
- The Sushi relation requires the exact reviewed WETH pair and a positive incident outcome. It is historical attribution, not current exploitability or loss. Known NFT permissions are described only in their reviewed per-token or per-contract scope. Permit2 and unreviewed semantics remain manual.
- The next-action answer references the existing P16 review guidance; the panel neither enables nor sends an action. Source references navigate within the existing evidence view. Private reads use the existing authenticated P15 route; P17 adds no endpoint, so it cannot ask for another tenant's context.

## Reproduce

With the existing local Chrome/Playwright tooling available:

```powershell
node --test artifacts/sigil/permission-assistant.test.cjs
node scripts/verify-p11-cloud-browser.mjs --assistant
$env:VITE_SIGIL_LOCAL_ASSISTANT = 'true'
pnpm --filter @workspace/sigil build
node scripts/verify-solana-comparison.mjs --assistant
Remove-Item Env:VITE_SIGIL_LOCAL_ASSISTANT
pnpm run build
node scripts/verify-solana-comparison.mjs
pnpm test:baseline
```

The browser verifiers use synthetic evidence, not actual users or provider credentials. EVM covers desktop, 390 px and 320 px; Solana covers desktop and 390 px. The UI flag additionally requires the literal IPv4 loopback host; the default build remains disabled. No CI, hosted preview, paid resource or production setting was changed.

## Result

Local acceptance passed: four focused test cases, 611 baseline tests plus the compatibility suites, the workspace build and the flagged desktop/mobile browser flows. The default-off Solana browser flow remained usable. EVM browser controls verified no new API call when answering, source navigation, refreshed earlier/later references, unavailable and stale answers, rejection of a contradictory zero row, and no current claim on a distinct paused block despite a contradictory freshness flag. An independent static review confirmed the eligibility, original watch identity and state/amount fixes. No change was required to public API or generated contracts.

Optional AI wording remains **not implemented**. Reconsider only via a separate, explicitly approved flag after vendor/privacy review, spend and deadline controls, grounding/refusal checks and a deterministic fallback. This local phase does not make a release or vendor approval claim.
