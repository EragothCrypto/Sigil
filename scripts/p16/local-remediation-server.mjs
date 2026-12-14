import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { load } from '../p11/verify-watch-store.mjs';

const requireApi=createRequire(new URL('../../artifacts/api-server/package.json',import.meta.url));
const express=requireApi('express');
const files={
  '/':'local-remediation.html',
  '/local-remediation.css':'local-remediation.css',
  '/local-remediation.mjs':'local-remediation.mjs',
};

export async function startLocalRemediation(config,{enabled=()=>false}={}) {
  const {createLocalRemediationSession,createLocalRemediationRouter}=load(
    '../../actions/local-remediation','../../actions/local-remediation-router');
  const app=express();
  app.disable('x-powered-by');
  const capability=randomBytes(32).toString('base64url');
  const session=createLocalRemediationSession(config,enabled);
  const {outputFiles:[walletValidation]}=requireApi('esbuild').buildSync({
    entryPoints:[fileURLToPath(new URL('./local-spl-wire.mjs',import.meta.url))],platform:'browser',format:'esm',
    nodePaths:[fileURLToPath(new URL('../../artifacts/api-server/node_modules',import.meta.url))],bundle:true,write:false,
  });
  let origin;
  app.use((req,res,next)=>{
    if (!origin || req.socket.remoteAddress!=='127.0.0.1' || req.get('Host')!==new URL(origin).host) {res.sendStatus(421);return;}
    res.set({'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
    next();
  });
  for (const [route,file] of Object.entries(files)) {
    app.get(route,(_req,res)=>{
      if (!session.context()) {res.sendStatus(404);return;}
      res.sendFile(fileURLToPath(new URL(file,import.meta.url)),{cacheControl:false});
    });
  }
  app.get('/local-spl-wire.mjs',(_req,res)=>{
    if (!session.context()) {res.sendStatus(404);return;}
    res.type('application/javascript').send(walletValidation.text);
  });
  const server=app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    origin='http://127.0.0.1:'+server.address().port;
    app.use('/api/local-remediation',createLocalRemediationRouter(origin,capability,session));
  } catch (error) {server.close();throw error;}
  return {
    origin,launch:origin+'/#'+capability,
    close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));},
  };
}
