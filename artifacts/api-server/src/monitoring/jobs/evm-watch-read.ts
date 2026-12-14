import {cloudAccountId,withCloudAccountTransaction,type ConnectCloud} from '../cloud/account-transaction.js';

export function createEvmWatchRead(connect:ConnectCloud) {
  return async (accountId:string,watchId:string) => {
    if (!cloudAccountId.test(watchId)) return null;
    return withCloudAccountTransaction(connect,accountId,false,async client=>{
      const {rows:[row]} = await client.query<{report:Record<string,unknown>|null}>(
        'SELECT sigil_cloud.own_evm_watch($1) AS report',[watchId]);
      return row?.report ?? null;
    });
  };
}
