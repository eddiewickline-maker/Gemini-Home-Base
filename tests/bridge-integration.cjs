const assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const origin='https://127.0.0.1',dash='https://eddiewickline-maker.github.io';
const owner='local-test-owner-key-only-0123456789-abcdef', dashboard='local-test-dashboard-key-only-0123456789-abcdef';
(async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({name:'test',modules:true,scriptPath:'.test-build/index.js',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],kvNamespaces:['OAUTH_KV'],bindings:{DIXIE_OWNER_KEY:owner,DIXIE_DASHBOARD_KEY:dashboard,MCP_RESOURCE:origin+'/mcp'}}));
 const req=(p,o={})=>mf.dispatchFetch(origin+p,o);
 const post=(p,payload,headers={})=>req(p,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)});
 const read=async(r,expected)=>{const body=await r.text();assert.equal(r.status,expected,body);return JSON.parse(body)};
 try{
  assert.equal((await read(await req('/health'),200)).database,true);
  assert.equal((await req('/mcp')).status,401);
  assert.equal((await req('/api/state',{headers:{Origin:dash}})).status,401);
  assert.equal((await req('/api/state',{headers:{Origin:'https://not-authorized.example',Authorization:'Bearer '+dashboard}})).status,403);
  const registered=await read(await post('/oauth/register',{client_name:'Local MCP test',redirect_uris:['https://example.com/callback'],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']}),201);
  const verifier='0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNO',challenge=createHash('sha256').update(verifier).digest('base64url');
  const query=new URLSearchParams({response_type:'code',client_id:registered.client_id,redirect_uri:'https://example.com/callback',code_challenge:challenge,code_challenge_method:'S256',state:'teststate',scope:'vault:access',resource:origin+'/mcp'});
  const auth=await req('/authorize?'+query);const html=await auth.text();assert.equal(auth.status,200,html);
  const handle=html.match(/name="handle" value="([^"]+)"/)[1],cookie=auth.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  const form=(key)=>({method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Origin:origin,Cookie:cookie},body:new URLSearchParams({handle,key,decision:'approve'}),redirect:'manual'});
  assert.equal((await req('/authorize',form('wrong-key'))).status,403);
  const consent=await req('/authorize',form(owner));assert.equal(consent.status,302,await consent.clone().text());
  const callback=new URL(consent.headers.get('Location'));assert.equal(callback.searchParams.get('state'),'teststate');
  const code=callback.searchParams.get('code');assert.ok(code);
  const token=await read(await req('/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:registered.client_id,code,redirect_uri:'https://example.com/callback',code_verifier:verifier,resource:origin+'/mcp'})}),200);
  assert.ok(token.access_token);
  const mcpHeaders={Host:new URL(origin).host,Authorization:'Bearer '+token.access_token,Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-06-18'};
  const rpc=async(method,params,id=1)=>{
   const r=await post('/mcp',{jsonrpc:'2.0',id,method,params},mcpHeaders);const body=await r.text();assert.equal(r.status,200,body);
   const json=JSON.parse(body.startsWith('{')?body:body.split('\n').find(x=>x.startsWith('data: ')).slice(6));assert.ok(!json.error,body);return json.result;
  };
  const hello=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}});
  assert.ok(hello.serverInfo);
  const list=await rpc('tools/list',{});assert.equal(list.tools.length,5);
  const added=await rpc('tools/call',{name:'add_card',arguments:{room:'sp_fiction',kind:'note',title:'Local test note',note:'*Italics*'}});assert.ok(!added.isError,JSON.stringify(added));
  const card=JSON.parse(added.content[0].text);
  const got=await rpc('tools/call',{name:'get_card',arguments:{id:card.id}});assert.equal(JSON.parse(got.content[0].text).note,'*Italics*');
  const apiHeaders={Origin:dash,Authorization:'Bearer '+dashboard,'Content-Type':'application/json'};
  const snapshot=await read(await req('/api/state',{headers:apiHeaders}),200);assert.equal(snapshot.revision,1);assert.equal(snapshot.state.items[0].id,card.id);
  const put=(revision,state)=>req('/api/state',{method:'PUT',headers:apiHeaders,body:JSON.stringify({revision,state})});
  assert.equal((await put(0,snapshot.state)).status,409);
  snapshot.state.items[0].title='Edited on dashboard';assert.equal((await put(1,snapshot.state)).status,200);
  const edit=await rpc('tools/call',{name:'update_card',arguments:{id:card.id,note:'**Changed**'}});assert.ok(!edit.isError);
  const final=await read(await req('/api/state',{headers:apiHeaders}),200);assert.equal(final.state.items[0].title,'Edited on dashboard');assert.equal(final.state.items[0].note,'**Changed**');
  console.log('PASS: OAuth PKCE registration and consent, unauthorized rejection, authenticated MCP, vault persistence, revision conflict and shared dashboard state.');
 }finally{await mf.dispose()}
})().catch(e=>{console.error(e);process.exitCode=1});
