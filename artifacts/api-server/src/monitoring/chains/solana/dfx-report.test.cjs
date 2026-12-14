const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildSync} = require('esbuild');
const {getBase58Decoder} = require('@solana/kit');

function load() {
  const {outputFiles: [bundle]} = buildSync({entryPoints: [`${__dirname}/dfx-report.ts`],
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false});
  const module = {exports: {}};
  new Function('module','require',bundle.text)(module,require);
  return module.exports;
}
const signer = getBase58Decoder().decode(Buffer.alloc(32,7));
const sig = getBase58Decoder().decode(Buffer.alloc(64,8));
const scope = {wallet: signer, cluster:'mainnet-beta'};
const history = {coverage:'partial', pagesRead:2, signaturesChecked:4, receiptsRead:3,
  next:{signature:sig,slot:475000010}, observed:[{signature:sig,slot:475000010,invocation:'inner'}], gaps:['page_budget']};
const noMatch = {state:'no_match', evidence:{anchorSlot:475820000,deploymentReadSlot:475820001,accountSlot:475820002,deploymentSlot:451496928},
  position:{balanceRaw:'0',frozenRaw:'0',accountCount:0,decimals:6}};

test('historical evidence can annotate but not replace a valid current read', () => {
  const {makeDfxReport} = load();
  const prior = makeDfxReport(scope,noMatch,history);
  assert.equal(prior.status,'historical_activity');
  assert.equal(prior.current.state,'no_match');
  assert.equal(prior.history.coverage,'partial');
  assert.equal(prior.history.observed[0].invocation,'inner');
  const incomplete = makeDfxReport(scope,{state:'incomplete',reason:'unverified_reads'},history);
  assert.equal(incomplete.status,'incomplete');
  assert.equal(incomplete.history.observed.length,1);
  assert.deepEqual(incomplete.current,{state:'incomplete',reason:'unverified_reads'});
});

test('the exact scoped no-match does not depend on history coverage; unsupported never admits history', () => {
  const {makeDfxReport} = load();
  const negative = makeDfxReport(scope,noMatch,null);
  assert.equal(negative.status,'no_match');
  assert.equal(negative.history,null);
  assert.equal(negative.scope.incident,'drift-2026-04-01-recovery');
  assert.equal(makeDfxReport({...scope,cluster:'devnet'},noMatch,history).status,'unsupported');
  assert.equal(makeDfxReport({...scope,cluster:'devnet'},noMatch,history).history,null);
});
