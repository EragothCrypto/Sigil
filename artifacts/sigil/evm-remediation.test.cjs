const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {stripTypeScriptTypes}=require('node:module');

async function load() {
  const source=stripTypeScriptTypes(readFileSync(__dirname+'/src/lib/evm-remediation.ts','utf8'));
  return import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
}
test('only fresh, scoped WETH allowance links to the fixed external reference',async()=>{
  const {evmRemediation}=await load();
  const input={fresh:true,kind:'erc20',token:'0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    spender:'0x'+'7'.repeat(40),state:'positive',allowanceRaw:'5'};
  const guidance=evmRemediation(input);
  assert.equal(guidance.mode,'external_review');
  assert.equal(guidance.href,'https://revoke.cash/learn/approvals/how-to-revoke-token-approvals');
  for(const patch of [{fresh:false},{kind:'nft_operator'},{token:'0x'+'8'.repeat(40)},
    {state:'unsupported'},{spender:'https://example.test'},{spender:'0x000000000022d473030f116ddee9f6b43ac78ba3'},
    {allowanceRaw:'0'},{allowanceRaw:'9'.repeat(78)}]) {
    assert.equal(evmRemediation({...input,...patch}).mode,'manual_review');
    assert.equal(evmRemediation({...input,...patch}).href,null);
  }
});
