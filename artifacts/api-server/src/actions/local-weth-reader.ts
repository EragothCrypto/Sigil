import { encodeFunctionData,keccak256,parseAbi,toHex } from 'viem';
import { WETH_MAINNET, WETH_RUNTIME } from '../monitoring/chains/evm/erc20-rights.js';
import { evmAddress,evmQuantity,evmWord } from '../monitoring/chains/evm/permission-candidates.js';
import { boundedRpcJson } from '../routes/sigil/evidence-rpc.js';
import type { WethAnchor,WethPayload,WethReader } from './weth-revoke.js';

const expectedChain = '0x7a69';
const abi = parseAbi(['function allowance(address owner, address spender) view returns (uint256)']);
type Method = 'eth_chainId'|'eth_getBlockByNumber'|'eth_getCode'|'eth_call'|'eth_getTransactionByHash'|'eth_getTransactionReceipt';
const record = (v:unknown):v is Record<string,unknown> => !!v && typeof v==='object' && !Array.isArray(v);
const blockHash = (v:unknown):v is `0x${string}` => evmWord(v) && !/^0x0+$/.test(v) && v===v.toLowerCase();
function block(value:unknown) {
  if (!record(value) || !blockHash(value.hash)) throw Error('local_weth_block_unavailable');
  const number=evmQuantity(value.number);
  if (number===null) throw Error('local_weth_block_unavailable');
  return {number:number.toString(),hash:value.hash};
}

export function createLocalWethReader(origin:string, genesis:string, transport:typeof fetch = fetch):WethReader {
  const parsed=new URL(origin);
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin) || parsed.origin!==origin ||
      !parsed.port || !blockHash(genesis)) throw Error('local_weth_origin_or_genesis_invalid');
  function session() {
    let id=0;
    const deadline=AbortSignal.timeout(10_000);
    async function rpc(method:Method,params:unknown[]) {
      if (id>=12 || deadline.aborted) throw Error('local_weth_rpc_budget');
      const requestId=++id;
      const response=await transport(origin,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
        signal:deadline,body:JSON.stringify({jsonrpc:'2.0',id:requestId,method,params})});
      const result=await boundedRpcJson(response);
      if (!record(result) || result.jsonrpc!=='2.0' || result.id!==requestId || Object.hasOwn(result,'error') ||
          !Object.hasOwn(result,'result')) throw Error('local_weth_rpc_unavailable');
      return result.result;
    }
    async function verifyChain() {
      if (await rpc('eth_chainId',[])!==expectedChain) throw Error('local_weth_chain_mismatch');
      const root=block(await rpc('eth_getBlockByNumber',['0x0',false]));
      if (root.number!=='0'||root.hash!==genesis) throw Error('local_weth_genesis_mismatch');
    }
    const finalized=async()=>block(await rpc('eth_getBlockByNumber',['finalized',false]));
    async function canonical(anchor:WethAnchor, tip:WethAnchor) {
      if (!blockHash(anchor.hash) || !/^(?:0|[1-9][0-9]{0,19})$/.test(anchor.number) ||
          BigInt(anchor.number)>BigInt(tip.number)) return false;
      const header=block(await rpc('eth_getBlockByNumber',[toHex(BigInt(anchor.number)),false]));
      return header.hash===anchor.hash && header.number===anchor.number;
    }
    async function code(address:string,anchor:WethAnchor) {
      const raw=await rpc('eth_getCode',[address,{blockHash:anchor.hash,requireCanonical:true}]);
      if (typeof raw!=='string' || raw.length>49154 || !/^0x(?:[a-f0-9]{2})*$/.test(raw)) throw Error('local_weth_code_unavailable');
      return raw as `0x${string}`;
    }
    return {rpc,verifyChain,finalized,canonical,code};
  }
  return {
    async read(owner,spender,prior) {
      if (!evmAddress(owner) || !evmAddress(spender)) throw Error('local_weth_invalid_pair');
      const io=session();
      await io.verifyChain();
      const anchor=await io.finalized();
      const previousCanonical=await io.canonical(prior,anchor);
      if (!previousCanonical) throw Error('local_weth_previous_anchor_changed');
      const wethCodeHash=keccak256(await io.code(WETH_MAINNET,anchor));
      const ownerHasCode=(await io.code(owner,anchor))!=='0x';
      const data=encodeFunctionData({abi,functionName:'allowance',args:[owner,spender]});
      const allowance=await io.rpc('eth_call',[{to:WETH_MAINNET,data,gas:'0x493e0'},
        {blockHash:anchor.hash,requireCanonical:true}]);
      if (!evmWord(allowance) || !await io.canonical(anchor,anchor)) throw Error('local_weth_state_unavailable');
      return {genesis,anchor,previousCanonical,wethCodeHash,ownerHasCode,allowance};
    },
    async receipt(hash) {
      if (!blockHash(hash)) throw Error('local_weth_invalid_transaction');
      const io=session();
      await io.verifyChain();
      const tip=await io.finalized();
      const receipt=await io.rpc('eth_getTransactionReceipt',[hash]);
      if (receipt===null) return null;
      if (!record(receipt) || receipt.transactionHash!==hash || !blockHash(receipt.blockHash) ||
          (receipt.status!=='0x1' && receipt.status!=='0x0')) throw Error('local_weth_receipt_unavailable');
      const number=evmQuantity(receipt.blockNumber);
      if (number===null) throw Error('local_weth_receipt_unavailable');
      if (number>BigInt(tip.number)) return {genesis,hash,status:'pending'};
      const anchor={number:number.toString(),hash:receipt.blockHash};
      const tx=await io.rpc('eth_getTransactionByHash',[hash]);
      if (!record(tx) || tx.hash!==hash || tx.blockHash!==receipt.blockHash || tx.blockNumber!==receipt.blockNumber ||
          tx.from!==receipt.from || tx.to!==receipt.to || !evmAddress(tx.from) || !evmAddress(tx.to) ||
          tx.chainId!==expectedChain || !['0x0','0x1','0x2'].includes(String(tx.type)) ||
          (tx.authorizationList!==undefined && (!Array.isArray(tx.authorizationList) || tx.authorizationList.length!==0)) ||
          (tx.accessList!==undefined && (!Array.isArray(tx.accessList) || tx.accessList.length!==0)) ||
          typeof tx.input!=='string' || !/^0x[a-f0-9]{136}$/.test(tx.input) || tx.value!=='0x0' ||
          !await io.canonical(anchor,tip) || keccak256(await io.code(WETH_MAINNET,anchor))!==WETH_RUNTIME ||
          !await io.canonical(tip,tip)) throw Error('local_weth_receipt_unavailable');
      const payload:WethPayload={chainId:31337,from:tx.from,to:tx.to,data:tx.input,value:tx.value};
      return {genesis,hash,status:receipt.status==='0x1'?'finalized':'reverted',anchor,payload};
    },
  };
}
