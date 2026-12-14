import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const api=new URL('../artifacts/api-server/',import.meta.url);
const requireApi=createRequire(new URL('package.json',api));
const kit=requireApi('@solana/kit');
const token=requireApi('@solana-program/token');
const {outputFiles:[compiled]}=requireApi('esbuild').buildSync({
  entryPoints:[fileURLToPath(new URL('./p16/local-spl-wire.mjs',import.meta.url))],platform:'browser',format:'esm',
  nodePaths:[fileURLToPath(new URL('node_modules',api))],bundle:true,write:false,
});
const {validUnsignedRevoke}=await import('data:text/javascript;base64,'+Buffer.from(compiled.contents).toString('base64'));

test('browser decoder accepts exactly one unsigned owner-paid SPL revoke and matching lifetime', async()=>{
  const [owner,source,other]=await Promise.all(Array.from({length:3},()=>kit.generateKeyPairSigner()));
  const lifetime={blockhash:owner.address,lastValidBlockHeight:20n};
  const revoke=token.getRevokeInstruction({source:source.address,owner});
  const scope={owner:owner.address,account:source.address};
  function encode(instructions,payer=owner) {
    let msg=kit.setTransactionMessageFeePayer(payer.address,kit.createTransactionMessage({version:'legacy'}));
    msg=kit.setTransactionMessageLifetimeUsingBlockhash(lifetime,msg);
    const tx=kit.compileTransaction(kit.appendTransactionMessageInstructions(instructions,msg));
    return Buffer.from(kit.getTransactionEncoder().encode(tx)).toString('base64');
  }
  const valid=encode([revoke]);
  assert.equal(validUnsignedRevoke(valid,scope,lifetime.blockhash),true);
  assert.equal(validUnsignedRevoke(valid,scope,other.address),false);
  assert.equal(validUnsignedRevoke(encode([revoke,revoke]),scope,lifetime.blockhash),false);
  assert.equal(validUnsignedRevoke(encode([revoke],other),scope,lifetime.blockhash),false);
  const byteTampered=Buffer.from(valid,'base64');
  byteTampered[byteTampered.length-1]=3;
  assert.equal(validUnsignedRevoke(byteTampered.toString('base64'),scope,lifetime.blockhash),false);
});
