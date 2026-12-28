const test=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
function localDb(){
 const sql=new DatabaseSync(':memory:');
 const db={withSession:()=>db,prepare(query){
  const stmt=sql.prepare(query);let args=[];
  return {bind(...values){args=values;return this},async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async all(){return {results:stmt.all(...args)}},async first(){return stmt.get(...args)||null}};
 }};
 return {db,sql};
}

const tick=()=>new Promise(r=>setImmediate(r));
class Socket extends EventTarget{
 sent=[];
 send(x){this.sent.push(x)}
 accept(){}
 close(code,reason){this.closed=reason||true}
 recv(data){this.dispatchEvent(new MessageEvent('message',{data}))}
 event(type,fields={}){this.recv(JSON.stringify({type,...fields}))}
 last(){return JSON.parse(this.sent.at(-1))}
}
test('D1 serializes starts, applies cooldown and rolls over by UTC day',async()=>{
 const {reserve}=await import('../dixie/voice.mjs'),{db}=localDb();
 assert.deepEqual(await Promise.all([reserve(db,0),reserve(db,0)]),[true,false]);
 assert.equal(await reserve(db,139999),false);
 assert.equal(await reserve(db,140000),true);
 assert.equal(await reserve(db,300000),false);
 assert.equal(await reserve(db,86400000),true);
});
async function setup(ok=true,manual=false,db=localDb().db){
 const {bridge}=await import('../dixie/voice.mjs'),deck=new Socket(),ai=new Socket();
 bridge(deck,{DB:db,OPENAI_API_KEY:'mock'},async()=>ok,async(url,opts)=>{assert.equal(opts.redirect,'manual');ai.connected=true;return {webSocket:ai}},manual);
 deck.recv('mock approval');await tick();
 if(deck.closed)return {deck,ai};if(ok){assert.equal(ai.last().session.audio.input.turn_detection?.create_response,manual?undefined:false);ai.event('session.updated')}
 if(ok&&!manual)ai.event('input_audio_buffer.committed');
 return {deck,ai};
}
test('wrong origin and wrong approval never connect',async()=>{
 const {voiceRoute}=await import('../dixie/voice.mjs');
 assert.equal(voiceRoute(new Request('https://test'),{},'https://expected').status,403);
 const {deck,ai}=await setup(false);
 assert.equal(deck.closed,'denied');assert.ok(!ai.connected);
});
test('PCM, interruption, usage accounting, no arbitrary events',async()=>{
 const {deck,ai}=await setup();
 assert.equal(ai.last().type,'response.create');
 deck.recv(new ArrayBuffer(1920));await tick();assert.equal(ai.last().type,'input_audio_buffer.append');
 ai.event('response.output_audio.delta',{item_id:'one',delta:btoa('a'.repeat(1920))});
 ai.event('input_audio_buffer.speech_started');assert.equal(deck.sent.at(-1),'interrupt');
 deck.recv('heard 20');assert.equal(ai.last().type,'conversation.item.truncate');
 ai.event('response.done',{response:{usage:{input_tokens:220,output_tokens:50}}});
 ai.event('input_audio_buffer.speech_stopped');ai.event('input_audio_buffer.committed');
 assert.equal(ai.last().type,'response.create');
 deck.event('session.update');assert.equal(deck.closed,'format');assert.ok(ai.closed);
});
test('allowance ends session before the next reply',async()=>{
 const {deck,ai}=await setup();
 for(let i=1;i<=4&&!deck.closed;i++){
  ai.event('response.done',{response:{usage:{input_tokens:i*600,output_tokens:380}}});
  ai.event('input_audio_buffer.committed');
 }
 assert.equal(deck.closed,'budget');assert.ok(ai.closed);
});
test('silence and time limit close both sockets',async t=>{
 t.mock.timers.enable({apis:['Date','setInterval'],now:1000000});
 const a=await setup();
 a.ai.event('response.done',{response:{usage:{input_tokens:200,output_tokens:50}}});
 t.mock.timers.tick(30000);assert.equal(a.deck.closed,'idle');assert.ok(a.ai.closed);
 const b=await setup();t.mock.timers.tick(120000);assert.equal(b.deck.closed,'time');assert.ok(b.ai.closed);
});
test('workerd WebSocket pair streams a simulated round trip with local D1',async()=>{
 const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
 const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../dixie/voice.mjs'),'utf8');
 const script=src.replace('authorize,fetch,new URL','authorize,simulated,new URL')+`
 async function simulated(url,opts){
  const request=new Request(url,opts);
  if(request.redirect!=='manual'||request.headers.get('Authorization')!=='Bearer mock')throw Error();
  const [client,server]=Object.values(new WebSocketPair());
  server.accept();
  server.addEventListener('message',({data})=>{
   const msg=JSON.parse(data);
   if(msg.type==='session.update')server.send(JSON.stringify({type:'session.updated'}));
   if(msg.type==='input_audio_buffer.append')server.send(JSON.stringify({type:'input_audio_buffer.committed'}));
   if(msg.type==='input_audio_buffer.append')server.send(JSON.stringify({type:'response.output_audio.delta',item_id:'one',delta:msg.audio}));
  });
  return {webSocket:client};
 }
 export default {fetch(req,env){return voiceRoute(req,env,'https://deck.test',async key=>key==='approval')}};
 `;
 const mf=new Miniflare(convertV4MiniflareOptions({name:'voice-test',modules:true,script,compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],bindings:{OPENAI_API_KEY:'mock',DIXIE_DECISION_KEY:'approval'}}));
 try{
  const res=await mf.dispatchFetch('https://127.0.0.1/api/voice',{headers:{Upgrade:'websocket',Origin:'https://deck.test'}});
  assert.equal(res.status,101);
  const ws=res.webSocket;
  await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('socket timeout')),5000);
   ws.addEventListener('message',({data})=>{
    if(data==='ready')ws.send(new Uint8Array(1920));
    else if(data==='audio '+btoa('\0'.repeat(1920))){clearTimeout(timer);resolve()}
   });
   ws.addEventListener('close',e=>{clearTimeout(timer);reject(Error(e.reason))});
   ws.accept();ws.send('approval');
  });
  ws.close();
 }finally{await mf.dispose()}
});
test('silent hangup releases lease, two real calls then daily limit',async()=>{
 const {db}=localDb();
 const a=await setup(true,true,db);
 assert.equal(a.ai.last().type,'session.update');
 const active=await setup(true,true,db);
 assert.equal(active.deck.closed,'occupied');
 a.deck.dispatchEvent(new Event('close'));await tick();
 for(let i=0;i<2;i++){
  const {ai,deck}=await setup(true,true,db);
  deck.recv('commit');assert.equal(deck.sent.at(-1),'short');
  for(let j=0;j<8;j++)deck.recv(new ArrayBuffer(1920));
  deck.recv('commit');assert.equal(deck.sent.at(-1),'silent');
  for(let j=0;j<8;j++)deck.recv(new Int16Array(960).fill(700).buffer);
  assert.equal(deck.sent.at(-1),'receiving');
  deck.recv('commit');assert.equal(ai.last().type,'input_audio_buffer.commit');
  ai.event('input_audio_buffer.committed');assert.equal(ai.last().type,'response.create');
  assert.equal(deck.sent.at(-1),'thinking');
  deck.dispatchEvent(new Event('close'));await tick();
 }
 const {bridge}=await import('../dixie/voice.mjs'),deck=new Socket();
 bridge(deck,{DB:db},async()=>true,async()=>{throw Error()});
 deck.recv('mock approval');await tick();assert.equal(deck.closed,'daily');
});

test('private log orders late transcripts, supports resume, forget, deletion and opt-out',async()=>{
 const {bridge,voiceRoute}=await import('../dixie/voice.mjs'),{db}=localDb();
 const origin='https://deck.test',auth=async k=>k==='mock';
 async function request(action,extra={},key='mock'){
  return voiceRoute(new Request('https://worker.test/api/voice',{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+key},body:JSON.stringify({action,...extra})}),{DB:db},origin,auth);
 }
 assert.equal((await request('read',{},'relay')).status,401);
 assert.equal((await request('memory',{text:'x'.repeat(501)})).status,400);
 assert.equal((await (await request('memory',{text:'Remember the Foundry'})).json()).memory,'Remember the Foundry');
 async function start(opts){
  const ai=new Socket(),deck=new Socket();deck.readyState=1;
  bridge(deck,{DB:db,OPENAI_API_KEY:'mock'},auth,async()=>({webSocket:ai}),true);
  deck.recv('v3 '+JSON.stringify({key:'mock',...opts}));await tick();
  return {deck,ai};
 }
 const {deck,ai}=await start({save:true,memory:true});
 assert.equal(ai.last().session.audio.input.transcription.model,'gpt-transcribe');
 ai.event('session.updated');assert.match(ai.sent.at(-1),/Remember the Foundry/);
 ai.event('input_audio_buffer.committed',{item_id:'first'});
 ai.event('response.created');
 ai.event('response.output_audio_transcript.done',{transcript:'Hello Ed'});
 ai.event('response.done',{response:{status:'completed',usage:{input_tokens:300,output_tokens:100}}});
 ai.event('conversation.item.input_audio_transcription.completed',{item_id:'first',transcript:'Hello Dixie'});
 await tick();
 assert.ok(deck.sent.at(-1).startsWith('record '));
 deck.dispatchEvent(new Event('close'));await tick();
 const {calls}=await (await request('read')).json();
 assert.deepEqual(calls[0].lines.map(x=>x.text),['Hello Dixie','Hello Ed']);
 const next=await start({resume:calls[0].id,save:false,memory:false});
 assert.equal(next.ai.last().session.audio.input.transcription,undefined);
 next.ai.event('session.updated');
 assert.match(next.ai.sent.at(-1),/Hello Dixie/);
 assert.doesNotMatch(next.ai.sent.at(-1),/Remember the Foundry/);
 next.deck.dispatchEvent(new Event('close'));await tick();
 assert.equal((await (await request('delete',{id:calls[0].id})).json()).calls.length,0);
 assert.equal((await (await request('memory',{text:''})).json()).memory,'');
});

test('rotation preserves memory and keeps the 20 most recent calls',async()=>{
 const {bridge,voiceRoute}=await import('../dixie/voice.mjs'),{db,sql}=localDb();
 const origin='https://deck.test';
 const query=async data=>(await voiceRoute(new Request('https://worker.test/api/voice',{method:'POST',headers:{Origin:origin,Authorization:'Bearer mock'},body:JSON.stringify(data)}),{DB:db},origin,async k=>k==='mock')).json();
 await query({action:'memory',text:'Keep this'});
 for(let i=1;i<=20;i++)sql.prepare('INSERT INTO voice_log VALUES (?,?,?)').run(String(i),i,'[]');
 const deck=new Socket(),ai=new Socket();
 bridge(deck,{DB:db,OPENAI_API_KEY:'mock'},async()=>true,async()=>({webSocket:ai}));
 deck.recv('v3 '+JSON.stringify({key:'mock',save:true}));await tick();
 ai.event('session.updated');
 ai.event('input_audio_buffer.committed',{item_id:'clip'});
 await tick();deck.dispatchEvent(new Event('close'));await tick();
 const {calls,memory}=await query({action:'read'});
 assert.equal(memory,'Keep this');assert.equal(calls.length,20);
 assert.equal(calls.at(-1).id,'2');
});
