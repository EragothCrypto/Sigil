const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createRequire}=require('node:module');
const ts=require('typescript');
const vm=require('node:vm');
const fromZod=createRequire(`${__dirname}/../../lib/api-zod/package.json`);
function compile(file,require) {
  const exports={};
  vm.runInNewContext(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
  }}).outputText,{exports,require,Date,Set,BigInt,TextEncoder});
  return exports;
}
function load() {
  const api=compile(`${__dirname}/../../lib/api-zod/src/generated/api.ts`,fromZod);
  const requireReport=name=>name==='@workspace/api-zod'?api:fromZod(name);
  const report=compile(`${__dirname}/src/lib/solana-report.ts`,requireReport);
  const requireLocal=name=>name.startsWith('./solana-report')?report:requireReport(name);
  return {...compile(`${__dirname}/src/lib/solana-actions.ts`,requireLocal),
    ...compile(`${__dirname}/src/lib/solana-evidence-file.ts`,requireLocal)};
}

test('one report round-trips with exact raw evidence and example provenance, dropping unrelated fields',()=>{
  const {solanaExample,encodeSolanaEvidence,decodeSolanaEvidence}=load();
  const first=solanaExample('review');
  first.generatedAt='2020-01-01T00:00:00.000Z';
  const foreign='A1TMhSGzQxMr1TboBKtgixKz1sS6REASMxPo1qsyTSJd';
  const text=encodeSolanaEvidence({...first,watchlist:[foreign],history:[{wallet:foreign}],
    delegates:[{...first.delegates[0],owner:foreign}]},'synthetic_example');
  assert.ok(text);
  assert.ok(!text.includes(foreign));
  assert.deepEqual(JSON.parse(text),{version:'sigil-solana-evidence-v1',source:'synthetic_example',report:JSON.parse(JSON.stringify(first))});
  const file=decodeSolanaEvidence(text);
  assert.equal(file.report.status,'review');
  assert.equal(file.report.delegates[0].spendableRaw,'250');
  assert.equal(file.source,'synthetic_example');
});

test('partial and unavailable outcomes are preserved while a report contradicting its coverage is refused',()=>{
  const {solanaExample,encodeSolanaEvidence,decodeSolanaEvidence}=load();
  for(const kind of ['partial','unavailable']) {
    const report=solanaExample(kind);
    const text=encodeSolanaEvidence(report,'recorded_rpc');
    assert.equal(decodeSolanaEvidence(text).report.status,kind);
    const forged=JSON.parse(text);
    forged.report.status='no_delegates_found';
    assert.equal(decodeSolanaEvidence(JSON.stringify(forged)),null);
  }
});

test('unsupported, malformed, oversized and future-dated imports are rejected',()=>{
  const {solanaExample,encodeSolanaEvidence,decodeSolanaEvidence,SOLANA_EVIDENCE_MAX_BYTES}=load();
  const text=encodeSolanaEvidence(solanaExample('review'),'synthetic_example');
  for(const input of ['{','null','x'.repeat(SOLANA_EVIDENCE_MAX_BYTES+1),
    text.replace('evidence-v1','evidence-v2'),text.replace('synthetic_example','verified_onchain')]) {
    assert.equal(decodeSolanaEvidence(input),null);
  }
  const future=JSON.parse(text);
  future.report.generatedAt='2099-01-01T00:00:00.000Z';
  assert.equal(decodeSolanaEvidence(JSON.stringify(future)),null);
  const mixed=JSON.parse(text);
  mixed.report.walletOwner={account:'A1TMhSGzQxMr1TboBKtgixKz1sS6REASMxPo1qsyTSJd',status:'observed',
    owner:mixed.report.wallet,slot:100};
  assert.equal(decodeSolanaEvidence(JSON.stringify(mixed)),null);
});
