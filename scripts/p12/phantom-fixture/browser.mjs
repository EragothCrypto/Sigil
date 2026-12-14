import {address, createSolanaRpc, getBase58Decoder, getBase64Encoder, isSome} from '@solana/kit';
import {getMintSize, getTokenDecoder, TOKEN_PROGRAM_ADDRESS} from '@solana-program/token';
import {buildFixture, buildRevoke, control} from './transaction.mjs';

const chain = 'solana:devnet';
const rpc = createSolanaRpc(location.origin + '/rpc');
const wallets = new Set();
const app = {register(...entries) {for (const entry of entries) wallets.add(entry); return () => entries.forEach(entry => wallets.delete(entry));}};
window.addEventListener('wallet-standard:register-wallet', event => event.detail(app));
window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', {detail: app}));
const button = document.querySelector('button');
const status = document.querySelector('[role=status]');
const output = document.querySelector('dl');
const revoke = location.search === '?revoke=1';
if (revoke) {
  document.querySelector('h1').textContent = 'Devnet-Delegation widerrufen';
  document.getElementById('description').textContent = 'Entfernt nur den Delegate des bestehenden Test-Token-Kontos. Es werden keine Token bewegt und keine neuen Token erstellt.';
  button.textContent = 'Widerruf in Phantom vorbereiten';
}
button.addEventListener('click', async () => {
  button.disabled = true;
  let sending = false;
  try {
    const wallet = [...wallets].find(candidate => candidate.name === 'Phantom');
    if (!wallet) throw new Error('Phantom wurde in diesem Browser nicht erkannt.');
    if (!wallet.features['standard:connect'] || !wallet.features['solana:signAndSendTransaction']) throw new Error('Phantom stellt die Solana-Funktion nicht bereit.');
    status.textContent = 'Phantom verbinden ...';
    const {accounts} = await wallet.features['standard:connect'].connect();
    const account = accounts[0];
    if (!account?.chains.includes(chain)) throw new Error('In Phantom zuerst Solana Devnet aktivieren und diese Seite neu laden.');
    if (revoke && account.address !== control.wallet) throw new Error('Bitte die ursprüngliche Test-Wallet in Phantom wählen.');
    if (await rpc.getGenesisHash().send() !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') throw new Error('Devnet konnte nicht bestätigt werden.');
    if (revoke) {
      const {value} = await rpc.getAccountInfo(address(control.ata), {commitment: 'finalized', encoding: 'base64'}).send();
      if (!value || value.owner !== TOKEN_PROGRAM_ADDRESS || value.executable) throw new Error('Test-Token-Konto nicht bestätigt.');
      const token = getTokenDecoder().decode(getBase64Encoder().encode(value.data[0]));
      if (token.owner !== control.wallet || token.mint !== control.mint || !isSome(token.delegate) ||
          token.delegate.value !== control.delegate || token.delegatedAmount !== 1n) throw new Error('Die erwartete Test-Delegation ist nicht aktiv. Kein Widerruf vorbereitet.');
    }
    const {value: blockhash} = await rpc.getLatestBlockhash({commitment: 'confirmed'}).send();
    const fixture = revoke ? await buildRevoke(account.address, blockhash) : await buildFixture(account.address, blockhash,
      await rpc.getMinimumBalanceForRentExemption(BigInt(getMintSize())).send());
    if (!wallet.accounts.some(item => item.address === account.address && item.chains.includes(chain))) throw new Error('Phantom-Konto oder Netzwerk wurde gewechselt.');
    status.textContent = 'In Phantom Konto und Devnet prüfen und die Testtransaktion bestätigen.';
    sending = true;
    const [{signature}] = await wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({account, chain, transaction: fixture.bytes});
    const signatureText = getBase58Decoder().decode(signature);
    output.hidden = false;
    for (const [id, value] of Object.entries({owner: account.address, delegate: fixture.delegate, signature: signatureText})) {
      document.getElementById(id).textContent = value;
    }
    status.textContent = 'Gesendet. Warte auf Finalisierung ...';
    for (let n = 0; n < 25; n++) {
      const {value: [confirmation]} = await rpc.getSignatureStatuses([signatureText]).send();
      if (confirmation?.err) {status.textContent = 'Devnet hat die Testtransaktion abgelehnt.'; return;}
      if (confirmation?.confirmationStatus === 'finalized') {
        status.textContent = revoke ? 'Finalisiert. Widerruf bestätigt.' : 'Finalisiert. Test-Wallet und Delegate sind bereit.';
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    status.textContent = 'Noch nicht finalisiert. Nicht erneut senden; prüfe die angezeigte Signatur auf Devnet.';
  } catch (error) {
    status.textContent = sending ? 'Phantom hat den Vorgang nicht bestätigt. Prüfe die Wallet-Aktivität, bevor du es erneut versuchst.'
      : error instanceof Error ? error.message : 'Der Test konnte nicht vorbereitet werden.';
  } finally {if (!sending) button.disabled = false;}
});
