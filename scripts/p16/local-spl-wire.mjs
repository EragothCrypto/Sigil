import {AccountRole,decompileTransactionMessage,getCompiledTransactionMessageDecoder,
  getTransactionDecoder,getTransactionEncoder} from '@solana/kit';

const program='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export function validUnsignedRevoke(wire,scope,blockhash) {
  try {
    if(typeof wire!=='string' || wire.length>1644 || !/^[A-Za-z0-9+/]+={0,2}$/.test(wire)) return false;
    const bytes=Uint8Array.from(atob(wire),char=>char.charCodeAt(0));
    const tx=getTransactionDecoder().decode(bytes);
    if(bytes.length>1232 || btoa(String.fromCharCode(...getTransactionEncoder().encode(tx)))!==wire ||
        Object.keys(tx.signatures).length!==1 || tx.signatures[scope.owner]!==null) return false;
    const compiled=getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if(compiled.version!=='legacy' || compiled.staticAccounts.length!==3 || compiled.lifetimeToken!==blockhash) return false;
    const message=decompileTransactionMessage(compiled);
    const [ix]=message.instructions;
    return message.feePayer.address===scope.owner && message.instructions.length===1 && ix.programAddress===program &&
      ix.data?.length===1 && ix.data[0]===5 && ix.accounts?.length===2 &&
      ix.accounts[0].address===scope.account && ix.accounts[0].role===AccountRole.WRITABLE &&
      ix.accounts[1].address===scope.owner && ix.accounts[1].role===AccountRole.WRITABLE_SIGNER;
  } catch {return false;}
}
