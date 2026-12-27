import {OAuthProvider} from '@cloudflare/workers-oauth-provider';
import {McpServer} from '@modelcontextprotocol/server';
import {createMcpHandler} from 'agents/mcp/server';
import {z} from 'zod';
import {InputError,read,write,mutate,addItem,updateItem} from './store.mjs';

const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const result=(body,status=200,extra={})=>new Response(JSON.stringify(body),{status,headers:{...headers,...extra}});
const configuredKey=k=>typeof k==='string'&&k.length>=32&&k.length<=256;
const hash=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
async function same(a,b){if(typeof a!=='string'||typeof b!=='string'||a.length>1024)return false;const x=await hash(a),y=await hash(b);let d=0;for(let i=0;i<x.length;i++)d|=x[i]^y[i];return d===0}
const epoch=async env=>Array.from(await hash('dixie-auth-v1:'+env.DIXIE_OWNER_KEY),x=>x.toString(16).padStart(2,'0')).join('');
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const scope='vault:access';
const DASHBOARD_ORIGIN='https://eddiewickline-maker.github.io';
const cors={'Access-Control-Allow-Origin':DASHBOARD_ORIGIN,'Access-Control-Allow-Methods':'GET, PUT, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type','Vary':'Origin'};
const ready=env=>!!env.DB&&!!env.OAUTH_KV&&configuredKey(env.DIXIE_OWNER_KEY);
// Gemini-only redirect allowlist published by Google Connected Apps.
const googleHosts=new Set(['oauth-redirect.googleusercontent.com','oauth-redirect-sandbox.googleusercontent.com','oauth-redirect-test.googleusercontent.com']);
function googleRedirect(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&googleHosts.has(u.hostname)&&/^\/(r|a)\/.+/.test(u.pathname)&&!u.hash}catch{return false}}
const hex=bytes=>Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
const enc=new TextEncoder(),dec=new TextDecoder();
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
async function consentKey(env){return crypto.subtle.importKey('raw',await hash('dixie-mobile-consent-v4:'+env.DIXIE_OWNER_KEY),'AES-GCM',false,['encrypt','decrypt'])}
async function createMobileConsent(env,handle,request){
 // Seal the full verified authorization request into one form field; no database
 // read-after-write or second hidden field is required to open it.
 const iv=crypto.getRandomValues(new Uint8Array(12)),id=hex(crypto.getRandomValues(new Uint8Array(32)));
 const sealed=await crypto.subtle.encrypt({name:'AES-GCM',iv},await consentKey(env),enc.encode(JSON.stringify({handle,request,id,expires:Date.now()+600000})));
 return 'v4.'+b64(iv)+'.'+b64(new Uint8Array(sealed));
}
async function openMobileConsent(env,token){
 if(!token)return {reason:'form-field-missing'};
 if(!token.startsWith('v4.'))return {reason:'stale-form-version'};
 if(token.length>15000||!/^v4\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))return {reason:'malformed-form-token'};
 let data;
 try{const [,iv,sealed]=token.split('.');const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv)},await consentKey(env),unb64(sealed));data=JSON.parse(dec.decode(decoded))}catch{return {reason:'form-token-verification-failed'}}
 if(!/^[a-f0-9]{64}$/.test(data.id)||!data.request||!data.handle||!Number.isFinite(data.expires))return {reason:'form-token-invalid'};
 if(data.expires<Date.now())return {reason:'form-token-expired'};
 return {data};
}
async function claimMobileConsent(db,data){
 // D1 enforces one-time use globally and atomically, independent of the browser.
 await db.prepare('CREATE TABLE IF NOT EXISTS dixie_used_consents (id TEXT PRIMARY KEY, expires INTEGER NOT NULL)').run();
 await db.prepare('DELETE FROM dixie_used_consents WHERE expires < ?').bind(Date.now()).run();
 const inserted=await db.prepare('INSERT OR IGNORE INTO dixie_used_consents (id,expires) VALUES (?,?)').bind(data.id,data.expires).run();
 return inserted.meta.changes===1;
}
function page(details,token){
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dixie Flatline // authorize</title><style>body{font:16px system-ui;margin:32px auto;max-width:480px;padding:16px;background:#111815;color:#e5e8dc}h1{color:#d4ee79}input,button{font:inherit;padding:12px;box-sizing:border-box}input{width:100%;background:#202c26;color:white;border:1px solid #87998b}button{margin:12px 6px 0 0}p{overflow-wrap:anywhere}small{color:#aab8a8}</style><h1>Dixie Flatline</h1><p><small>Mobile consent · build 4</small></p><p>Authorize <strong>'+escape(details.clientName)+'</strong> to read, add and update private vault cards and notes.</p><p>Redirect destination: <strong>'+escape(details.redirectHost)+'</strong></p>'+ (details.clientDomain?'<p>Client domain: '+escape(details.clientDomain)+'</p>':'<p><small>Client name is self-reported. Verify the destination before approving.</small></p>')+(details.redirectIsLoopback?'<p>Warning: a local program may receive this connection.</p>':'')+'<form method="post" action="/authorize"><input type="hidden" name="handle" value="'+escape(token)+'"><label for="key">Owner key</label><input id="key" type="password" name="key" autocomplete="current-password"><button name="decision" value="approve">Authorize</button><button name="decision" value="deny" formnovalidate>Cancel</button></form></html>';
}
function securedHtml(h){h.set('Content-Type','text/html; charset=utf-8');h.set('Cache-Control','no-store');h.set('X-Content-Type-Options','nosniff');h.set('Referrer-Policy','strict-origin');h.set('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://oauth-redirect.googleusercontent.com https://oauth-redirect-sandbox.googleusercontent.com https://oauth-redirect-test.googleusercontent.com; frame-ancestors 'none'; base-uri 'none'");return h}
const authHandler={async fetch(req,env){
 const url=new URL(req.url);
 if(url.pathname!=='/authorize')return result({error:'Not found'},404);
 const oauth=env.OAUTH_PROVIDER;
 let stage='start';
 try{
  if(req.method==='GET'){
   stage='parse-request';const parsed=await oauth.parseAuthRequest(req);stage='describe-client';const details=await oauth.describeConsent(parsed);
   if(details.scope.some(s=>s!==scope))return result({error:'Unsupported scope'},400);
   if(!googleRedirect(parsed.redirectUri)||parsed.responseType!=='code'||parsed.codeChallengeMethod!=='S256'||!parsed.codeChallenge)return result({error:'Only verified Gemini OAuth callbacks with PKCE are allowed.',stage:'validate-client',reason:'redirect-or-pkce'},400);
   stage='create-consent';const consent=await oauth.beginConsent(parsed);
   stage='create-mobile-consent';const token=await createMobileConsent(env,consent.handle,parsed);
   return new Response(page(details,token),{headers:securedHtml(consent.headers)});
  }
  if(req.method==='POST'){
   // Android/browser privacy contexts can suppress Origin or serialize it as null.
   // Reject explicit foreign origins and cross-site fetch metadata. The provider
   // still verifies its unguessable, browser-bound, expiring consent cookie/handle.
   const origin=req.headers.get('Origin'),site=req.headers.get('Sec-Fetch-Site');
   if((origin&&origin!=='null'&&origin!==url.origin)||(site&&!['same-origin','none'].includes(site)))return result({error:'Invalid origin'},403);
   const body=await req.text();if(body.length>16384)return result({error:'Invalid request'},400);
   const form=new URLSearchParams(body),token=form.get('handle')??'';
   const decision=form.get('decision');
   if(decision!=='deny'&&(decision!=='approve'||!await same(form.get('key'),env.DIXIE_OWNER_KEY)))return result({error:'Owner key incorrect. Return to Gemini and start authorization again.'},403);
   stage='verify-form-proof';const opened=await openMobileConsent(env,token);
   if(!opened.data)return result({error:'Consent form invalid. Restart from Gemini.',stage,reason:opened.reason},400);
   const {handle,request:saved}=opened.data;
   if(!googleRedirect(saved.redirectUri)||saved.responseType!=='code'||saved.codeChallengeMethod!=='S256'||!saved.codeChallenge)return result({error:'Invalid Gemini authorization request.'},400);
   stage='claim-form-proof';if(!await claimMobileConsent(env.DB,opened.data))return result({error:'Consent form was already used. Restart from Gemini.',stage,reason:'form-token-reused'},400);
   if(decision==='deny'){
    stage='deny-consent';try{const denied=await oauth.denyConsent(req,handle);return new Response(null,{status:302,headers:denied.headers})}catch{return result({error:'Authorization cancelled.'},400)}
   }
   // A fresh owner-key proof is required on every submission; there is no ambient
   // login session. If the browser suppresses the normal cookie, the server-stored,
   // single-use form proof plus the verified Google redirect and PKCE are required.
   stage='verify-consent';let request=saved, responseHeaders=new Headers();
   try{const approved=await oauth.approveConsent(req,handle,{scope:[scope]});request=approved.request;responseHeaders=approved.headers}
   catch(e){if(e?.description!=='This authorization was not started in this browser; start again')throw e}
   if(!googleRedirect(request.redirectUri)||request.responseType!=='code'||request.codeChallengeMethod!=='S256'||!request.codeChallenge)return result({error:'Invalid Gemini authorization request.'},400);
   stage='issue-code';const {redirectTo}=await oauth.completeAuthorization({request,userId:'owner',metadata:{},scope:[scope],props:{userId:'owner',epoch:await epoch(env)}});
   responseHeaders.set('Location',redirectTo);responseHeaders.set('Cache-Control','no-store');responseHeaders.set('Referrer-Policy','no-referrer');return new Response(null,{status:302,headers:responseHeaders});
  }
  return result({error:'Method not allowed'},405);
 }catch(e){
  // Report only a fixed diagnostic label, never the raw exception, input, cookie,
  // redirect URL, key or OAuth code.
  const detail=typeof e?.description==='string'?e.description:'';
  const message=typeof e?.message==='string'?e.message:'';
  let reason='unexpected';
  if(detail==='This authorization was not started in this browser; start again')reason='browser-cookie-missing';
  else if(detail==='This authorization belongs to a different browser session; start again')reason='browser-session-mismatch';
  else if(detail==='This authorization expired or was already used; start again')reason='consent-not-found';
  else if(detail==='Missing transaction handle')reason='missing-handle';
  else if(detail==='Invalid redirect URI'||message.startsWith('Invalid redirect URI.'))reason='redirect-validation';
  else if(['invalid_request','invalid_scope','unauthorized_client','unsupported_response_type','invalid_target'].includes(e?.code))reason=e.code;
  const hint=reason==='browser-cookie-missing'||reason==='browser-session-mismatch'?'Start authorization in one Chrome tab, allowing cookies. Do not switch browsers or private sessions.':reason==='consent-not-found'?'Start a new authorization in Gemini and wait 60 seconds on Dixie before submitting.':'Restart authorization from Gemini.';
  return result({error:'Authorization could not complete.',stage,reason,hint},400);
 }
}};
const str=(n)=>z.string().max(n), title=z.string().min(1).max(500);
const summary=i=>({id:i.id,room:i.room,kind:i.kind,title:i.title,url:i.url,tags:i.tags,favorite:i.favorite,updatedAt:i.updatedAt});
const payload=x=>({content:[{type:'text',text:JSON.stringify(x)}]});
const tool=fn=>async args=>{try{return payload(await fn(args??{}))}catch(e){return {...payload({error:e instanceof InputError?e.message:'Vault operation failed. Try again later.'}),isError:true}}};
function createServer(env){
 const s=new McpServer({name:'Dixie Flatline',version:'0.2.0'});
 s.registerTool('list_spaces',{description:'List the private vault spaces and their IDs.',annotations:{readOnlyHint:true}},tool(async()=> (await read(env.DB)).state.rooms));
 s.registerTool('list_cards',{description:'List saved cards and notes, optionally search by title or tag. Returns metadata, not note contents.',inputSchema:z.object({room:str(100).optional(),query:str(300).optional(),limit:z.number().int().min(1).max(100).optional(),offset:z.number().int().min(0).optional()}),annotations:{readOnlyHint:true}},tool(async({room,query,limit=50,offset=0})=>{
  const q=(query??'').toLowerCase(),items=(await read(env.DB)).state.items.filter(i=>(!room||i.room===room)&&(!q||[i.title,...i.tags].join(' ').toLowerCase().includes(q)));
  return {total:items.length,items:items.slice(offset,offset+limit).map(summary)};
 }));
 s.registerTool('get_card',{description:'Read one specific saved card or note by ID, including the private note text.',inputSchema:z.object({id:str(100)}),annotations:{readOnlyHint:true}},tool(async({id})=>{const i=(await read(env.DB)).state.items.find(x=>x.id===id);if(!i)throw new InputError('Card or note not found.');return i}));
 s.registerTool('add_card',{description:'Add a link, Gemini chat, project, or Markdown note that the owner explicitly requests. Use list_spaces to obtain the room ID. For chat/project/link provide the actual URL; do not invent one.',inputSchema:z.object({room:str(100),kind:z.enum(['chat','project','link','note']),title,url:str(4096).optional(),note:str(200000).optional(),tags:z.array(str(300)).max(200).optional(),favorite:z.boolean().optional()}),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false}},tool(input=>mutate(env.DB,state=>addItem(state,input))));
 s.registerTool('update_card',{description:'Update only specified fields on a card or note by ID, as requested by the owner. Omitted fields remain unchanged.',inputSchema:z.object({id:str(100),room:str(100).optional(),title:title.optional(),url:str(4096).optional(),note:str(200000).optional(),tags:z.array(str(300)).max(200).optional(),favorite:z.boolean().optional()}),annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true}},tool(({id,...patch})=>mutate(env.DB,state=>updateItem(state,id,patch))));
 return s;
}
async function dashboard(req,env){
 if(req.headers.get('Origin')!==DASHBOARD_ORIGIN)return result({error:'Forbidden origin'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 if(!configuredKey(env.DIXIE_DASHBOARD_KEY)||!await same(req.headers.get('Authorization'), 'Bearer '+env.DIXIE_DASHBOARD_KEY))return result({error:'Unauthorized'},401,cors);
 try{
  if(req.method==='GET')return result(await read(env.DB),200,cors);
  if(req.method==='PUT'){
   const body=await req.text();if(new TextEncoder().encode(body).length>1_050_000)return result({error:'Request too large'},413,cors);
   const {revision,state}=JSON.parse(body);await read(env.DB);const saved=await write(env.DB,revision,state);
   return saved?result(saved,200,cors):result({error:'Vault has changed. Pull the latest revision before saving.'},409,cors);
  }
  return result({error:'Method not allowed'},405,cors);
 }catch(e){return result({error:e instanceof InputError?e.message:'Vault operation failed'},e instanceof InputError||e instanceof SyntaxError?400:503,cors)}
}
export default {async fetch(req,env={},ctx){
 const path=new URL(req.url).pathname;
 if(req.method==='GET'&&(path==='/'||path==='/health')){
  let database=false;try{database=!!(env.DB&&await env.DB.prepare('SELECT 1 AS ok').first())}catch{}
  return result({service:'Dixie Flatline',build:'auth-mobile-consent-4',status:ready(env)&&database?'ready-for-authorization':'setup-required',connected:false,database,oauthStorage:!!env.OAUTH_KV,ownerKey:configuredKey(env.DIXIE_OWNER_KEY),dashboardKey:configuredKey(env.DIXIE_DASHBOARD_KEY),message:'Health does not verify a Gemini connection.'});
 }
 if(!ready(env))return result({error:'Private bridge is not configured yet.'},503);
 if(path==='/api/state')return dashboard(req,env);
 if(path.startsWith('/api/'))return result({error:'Not found'},404);
 const provider=new OAuthProvider({apiRoute:'/mcp',apiHandler:{async fetch(request,env,ctx){
   if(new URL(request.url).pathname!=='/mcp')return result({error:'Not found'},404);
   if(ctx.props?.userId!=='owner'||!await same(ctx.props?.epoch,await epoch(env)))return result({error:'Authorization expired; reconnect Gemini.'},401);
   return createMcpHandler(()=>createServer(env),{allowedHostnames:[new URL(env.MCP_RESOURCE).hostname]})(request,env,ctx);
 }},defaultHandler:authHandler,authorizeEndpoint:'/authorize',tokenEndpoint:'/oauth/token',clientRegistrationEndpoint:'/oauth/register',scopesSupported:[scope],requiredScopes:[scope],resourceMetadata:{resource:env.MCP_RESOURCE},accessTokenTTL:1800,refreshTokenTTL:2592000});
 return provider.fetch(req,env,ctx);
}};
