import { keccak256 } from 'viem';
import { WETH_MAINNET } from './erc20-rights.js';
import { evmWord } from './permission-candidates.js';
import { createPermissionRpc } from './permission-rpc.js';

const chain = 'eip155:1';
export const SUSHI_RP2 = '0x044b75f554b886a065b9567891e45c79542d7357';
export const AAVE_V3_POOL = '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2';
const sushiRuntime = '0xf9b86791ebacf39275775bec89c170be417ccc86a6b0d41bf020058f117337b8';
const aaveProxyRuntime = '0x96107dc4006b4c7fecd1827cfb275ffeef31e6194cd50466f85f8eb24ccf2679';
const emptyCodeHash = keccak256('0x');
export const sushiIncident = {
  id:'sushi-routeprocessor2-2023', registryVersion:1, chain, title:'Sushi RouteProcessor2',
  status:'historical', publishedAt:'2023-04-18', token:WETH_MAINNET, spender:SUSHI_RP2,
  predicate:'positive_current_weth_allowance_to_reviewed_router',
  requiredEvidence:['finalized_canonical_block','reviewed_token_and_spender_bytecode','exact_current_allowance'],
  sources:['https://www.sushi.com/blog/routeprocessor2-post-mortem',
    'https://etherscan.io/address/0x044b75f554b886a065b9567891e45c79542d7357'],
  guidance:'Review the exact WETH spender in a trusted wallet or approval manager. Remove unused approval manually.',
  limitations:'One token and spender on Ethereum only. This does not establish current exploitability, wallet victim status, loss or guaranteed transferability.',
} as const;

type Reader = ReturnType<typeof createPermissionRpc>;
type AllowanceReader = Pick<Reader,'readCodeHash'|'readAllowance'>;
type IncidentOutcome = 'verified_match'|'no_matching_permission'|'unavailable';
export async function readSushiAllowance(reader: AllowanceReader, verifiedWeth: () => Promise<boolean>) {
  const result = (outcome:IncidentOutcome,allowanceRaw:string|null,reason:string|null) =>
    ({incident:sushiIncident,outcome,allowanceRaw,reason});
  try {
    if (!await verifiedWeth()) return result('unavailable',null,'token_code_not_established');
    const spenderHash = await reader.readCodeHash(SUSHI_RP2);
    if (spenderHash !== sushiRuntime) return result('unavailable',null,'spender_code_not_established');
    const allowanceWord = await reader.readAllowance(WETH_MAINNET,SUSHI_RP2);
    if (!evmWord(allowanceWord)) return result('unavailable',null,'invalid_allowance_response');
    const allowance = BigInt(allowanceWord);
    return result(allowance>0n ? 'verified_match' : 'no_matching_permission',allowance.toString(),null);
  } catch {return result('unavailable',null,'incident_state_unavailable');}
}

type Anchor = Awaited<ReturnType<Reader['pin']>>;
type ProxyReader = Pick<Reader,'readCodeHash'|'readImplementationWord'>;
export type ProxyObservation = {
  chain:typeof chain;address:typeof AAVE_V3_POOL;implementation:`0x${string}`;implementationCodeHash:`0x${string}`;
  blockNumber:string;blockHash:`0x${string}`; timestamp:number;
};
const proxySources = ['https://aave.com/docs/aave-v3/markets/data','https://eips.ethereum.org/EIPS/eip-1967'];
const proxyLimits = 'Endpoint observations only; no intermediate upgrades, admin or beacon changes, code semantics or exploitability established.';
const proxyResult = (status:'observed'|'unsupported'|'incomplete'|'unavailable', observation:ProxyObservation|null, reason:string|null) =>
  ({status,observation,reason,sources:proxySources,limitations:proxyLimits});
export async function observeProxyImplementation(network:string,address:string,anchor:Anchor,reader:ProxyReader) {
  if (network!==chain || address.toLowerCase()!==AAVE_V3_POOL) return proxyResult('unsupported',null,'proxy_scope_unsupported');
  try {
    if (await reader.readCodeHash(AAVE_V3_POOL)!==aaveProxyRuntime) return proxyResult('incomplete',null,'proxy_code_not_established');
    const raw = await reader.readImplementationWord(AAVE_V3_POOL);
    if (!/^0x0{24}[a-f0-9]{40}$/.test(raw) || /^0x0+$/.test(raw)) return proxyResult('incomplete',null,'implementation_slot_not_established');
    const implementation = `0x${raw.slice(-40)}` as const;
    const implementationCodeHash = await reader.readCodeHash(implementation);
    if (!evmWord(implementationCodeHash) || implementationCodeHash===emptyCodeHash) return proxyResult('incomplete',null,'implementation_code_not_established');
    return proxyResult('observed',{chain,address:AAVE_V3_POOL,implementation,implementationCodeHash,
      blockNumber:anchor.number.toString(),blockHash:anchor.hash,timestamp:anchor.timestamp},null);
  } catch {return proxyResult('unavailable',null,'proxy_read_unavailable');}
}

export async function scanEvmProxyImplementation(network:string,address:string,options:Parameters<typeof createPermissionRpc>[1] = {},
  previous:ProxyObservation|null = null) {
  const incomplete = (status:'unsupported'|'unavailable',reason:string) =>
    ({...proxyResult(status,null,reason),comparison:'incomplete' as const});
  if (network!==chain || address.toLowerCase()!==AAVE_V3_POOL) return incomplete('unsupported','proxy_scope_unsupported');
  const reader = createPermissionRpc(AAVE_V3_POOL,options);
  try {
    const result = await observeProxyImplementation(network,address,await reader.pin(),reader);
    const priorCanonical = !!(previous && result.observation && previous.chain===chain &&
      previous.address===AAVE_V3_POOL && await reader.checkPriorAnchor(previous));
    if (!await reader.stillCanonical()) return incomplete('unavailable','anchor_unavailable');
    return {...result,comparison:compareProxyObservations(previous,result.observation,priorCanonical)};
  } catch {return incomplete('unavailable','pin_unavailable');}
}

// Compare only persisted observations from the same scope after revalidating the prior anchor.
export function compareProxyObservations(previous:ProxyObservation|null,current:ProxyObservation|null,priorCanonical = false) {
  if (!current) return 'incomplete';
  if (!previous) return 'first_observation';
  if (!priorCanonical || previous.chain!==current.chain || previous.address!==current.address) return 'incomplete';
  const older = BigInt(previous.blockNumber), newer = BigInt(current.blockNumber);
  const sameImplementation = previous.implementation===current.implementation;
  const sameCode = previous.implementationCodeHash===current.implementationCodeHash;
  if (older>newer || (older===newer && (previous.blockHash!==current.blockHash || !sameImplementation || !sameCode))
      || (older<newer && (previous.blockHash===current.blockHash || previous.timestamp>current.timestamp))) return 'incomplete';
  if (!sameImplementation) return 'implementation_changed';
  return sameCode ? 'unchanged' : 'implementation_code_changed';
}
