import { randomBytes,timingSafeEqual } from 'node:crypto';
import { json, Router, type ErrorRequestHandler } from 'express';
import type { createLocalRemediationSession } from './local-remediation.js';

type Session = ReturnType<typeof createLocalRemediationSession>;
const capabilityPattern=/^[A-Za-z0-9_-]{43}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const exact = (input:unknown,keys:string[]):input is Record<string,string> =>
  !!input && typeof input==='object' && !Array.isArray(input) && Object.keys(input).length===keys.length &&
  keys.every(key=>Object.hasOwn(input,key) && typeof (input as Record<string,unknown>)[key]==='string' &&
    (input as Record<string,string>)[key].length<=128);

export function createLocalRemediationRouter(origin:string,capability:string,session:Session) {
  const parsed=new URL(origin);
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin) || parsed.origin!==origin ||
      !capabilityPattern.test(capability)) throw Error('local_action_boundary_invalid');
  let bootstrap:Buffer|null=Buffer.from(capability,'ascii');
  const bootstrapUntil=performance.now()+120_000;
  let sessionSecret:Buffer|null=null;
  let sessionUntil=0;
  let windowStart=performance.now(),count=0;
  const router=Router({strict:true,caseSensitive:true});
  router.use((req,res,next)=>{
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
    const requestOrigin=req.get('Origin');
    const site=req.get('Sec-Fetch-Site');
    const supplied=req.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    const now=performance.now();
    const isStart=req.path==='/start'&&req.method==='POST';
    const expected=isStart&&now<bootstrapUntil ? bootstrap
      : !isStart&&now<sessionUntil ? sessionSecret : null;
    if (req.socket.remoteAddress!=='127.0.0.1' || req.get('Host')!==parsed.host ||
        req.originalUrl.includes('?') || (site!==undefined&&site!=='same-origin') ||
        (requestOrigin!==undefined&&requestOrigin!==origin) || (req.method==='POST'&&requestOrigin!==origin) ||
        !supplied || !expected || !timingSafeEqual(expected,Buffer.from(supplied,'ascii'))) {
      res.status(403).json({outcome:'denied'});return;
    }
    if (!session.context()) {
      bootstrap=null;sessionSecret=null;
      res.status(404).json({outcome:'disabled'});return;
    }
    if (performance.now()-windowStart>=60_000) {windowStart=performance.now();count=0;}
    if (++count>30) {res.status(429).json({outcome:'busy'});return;}
    if (req.method==='POST'&&!req.is('application/json')) {res.status(415).json({outcome:'invalid_request'});return;}
    next();
  });
  router.use(json({limit:'1024b',strict:true,inflate:false}));
  router.post('/start',(req,res)=>{
    if (!bootstrap || !exact(req.body,[])) {res.status(403).json({outcome:'denied'});return;}
    bootstrap=null;
    const next=randomBytes(32).toString('base64url');
    sessionSecret=Buffer.from(next,'ascii');
    sessionUntil=performance.now()+900_000;
    res.json({capability:next});
  });
  router.get('/context',(_req,res)=>{res.json(session.context());});
  router.post('/prepare',async (req,res)=>{
    const payload:unknown=req.body;
    if (!exact(payload,['chain','signer'])) {res.status(400).json({outcome:'invalid_request'});return;}
    res.json(await session.prepare({chain:payload.chain,signer:payload.signer}));
  });
  router.post('/handoff',async (req,res)=>{
    const payload:unknown=req.body;
    if (!exact(payload,['id','chain','signer']) || !uuid.test(payload.id)) {res.status(400).json({outcome:'invalid_request'});return;}
    res.json(await session.handoff(payload.id,{chain:payload.chain,signer:payload.signer}));
  });
  router.post('/verify',async (req,res)=>{
    const payload:unknown=req.body;
    if (!exact(payload,['id','submission']) || !uuid.test(payload.id)) {res.status(400).json({outcome:'invalid_request'});return;}
    res.json(await session.verify(payload.id,payload.submission));
  });
  const onError:ErrorRequestHandler=(error,_req,res,next)=>{
    if (res.headersSent) {next(error);return;}
    const code=(error as {status?:unknown})?.status;
    res.status(code===400||code===413||code===415?code:503).json({outcome:'unavailable'});
  };
  router.use(onError);
  return router;
}
