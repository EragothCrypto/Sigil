import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { load } from '../p11/verify-watch-store.mjs';

const apiRequire=createRequire(new URL('../../artifacts/api-server/package.json',import.meta.url));
const {parseAbi}=apiRequire('viem');
const {fetchTransaction,decodeInputEvidence,transactionFindings,renderFindings}=load(
  '../../routes/sigil/ethereum','../../routes/sigil/abi-evidence','../../routes/sigil/validated-findings');
const mainnet='mainnet';
const aave='0x431294ff0238c1b66a8e85bf08210825606cbf3bde284345ed2a02cf950145ac';
const euler='0xc310a0affe2169d1f6feec1c63dbc7f7c62a887fa48795d327d4d2da2d6b111d';
const nativeFetch=globalThis.fetch;
globalThis.fetch=async (url,init)=>{
  if(String(url)!=='https://ethereum.publicnode.com') throw Error('external_metadata_excluded');
  const {method}=JSON.parse(init.body);
  assert.ok(['eth_getTransactionByHash','eth_getTransactionReceipt','eth_getCode'].includes(method));
  return nativeFetch(url,{...init,redirect:'error'});
};
try {
  const tx=await fetchTransaction(aave,mainnet);
  assert.ok(tx && tx.status==='0x1' && tx.receiptEvidence.status==='available');
  assert.equal(tx.to.toLowerCase(),'0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2');
  const abi=parseAbi(['function supplyWithPermit(address asset,uint256 amount,address onBehalfOf,uint16 referralCode,uint256 deadline,uint8 permitV,bytes32 permitR,bytes32 permitS)']);
  const input=decodeInputEvidence(abi,tx.input,{network:mainnet,address:tx.to,blockTag:tx.blockNumber,scope:'current_only',proxyResolved:false});
  const aaveReport=renderFindings(transactionFindings({...tx,analysisEvidence:{
    version:'adapters-v1',network:mainnet,subject:tx.to,blockTag:tx.blockNumber,input,tokenStates:[],permissionStates:[],
    coverage:'partial',limits:['internal_traces_unavailable','isolated_balance_deltas_unavailable'],
    attempts:0,capabilities:{inputDecoding:true,reportedTokenState:false,reportedPermissionState:false,internalTraces:false,isolatedBalanceDeltas:false},
  }},mainnet,null,null)).validatedReport;
  assert.equal(aaveReport.version,'findings-v2');
  assert.equal(aaveReport.coverage,'partial');
  assert.ok(!aaveReport.findings.some(f=>f.category==='risk'));
  const description=JSON.stringify(aaveReport);
  for (const expected of ['Aave V3 Pool','supplyWithPermit','500000000','current_abi_only']) {
    assert.ok(description.includes(expected),`missing scoped Aave evidence: ${expected}`);
  }
  const historical=await fetchTransaction(euler,mainnet);
  assert.ok(historical && historical.status==='0x1' && historical.receiptEvidence.status==='available');
  const eulerReport=renderFindings(transactionFindings(historical,mainnet,null,null));
  assert.equal(eulerReport.verdict,'dangerous');
  assert.equal(eulerReport.validatedReport.evidenceRiskScore,80);
  assert.ok(eulerReport.validatedReport.findings.some(f=>f.code==='historical_incident'&&f.category==='risk'));
  const attribution=eulerReport.validatedReport.evidence.find(e=>e.incident);
  assert.equal(attribution.incident.hash,euler);
  assert.equal(attribution.incident.role,'exploit_execution');
  console.log('P15 golden Mainnet reads: published Aave transaction retains partial intent and no concrete risk; exact Euler transaction retains historical-risk-only attribution at 80.');
} finally {globalThis.fetch=nativeFetch;}
