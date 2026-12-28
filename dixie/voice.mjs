// One short, server-controlled voice trial. Never proxy arbitrary client events.
const MODEL='gpt-realtime-2.1-mini';
export async function reserve(db,now){
 await db.prepare('CREATE TABLE IF NOT EXISTS dixie_voice (id INTEGER PRIMARY KEY, day INTEGER, calls INTEGER, until_ms INTEGER)').run();
 const result=await db.prepare(`INSERT INTO dixie_voice VALUES(1,?,1,?)
 ON CONFLICT(id) DO UPDATE SET day=excluded.day,
 calls=CASE WHEN day=excluded.day THEN calls+1 ELSE 1 END, until_ms=excluded.until_ms
 WHERE until_ms<=? AND (day<>excluded.day OR calls<2)`)
 .bind(Math.floor(now/86400000),now+140000,now).run();
 return result.meta.changes===1;
}
// Compare the lease timestamp to prevent a late close releasing another call.
async function release(db,now,used){
 await db.prepare('UPDATE dixie_voice SET until_ms=0,calls=calls-? WHERE id=1 AND until_ms=?')
  .bind(used?0:1,now+140000).run();
}
export function voiceRoute(req,env,origin,authorize,ctx){
 if(req.headers.get('Origin')!==origin)return new Response(null,{status:403});
 const available=!!env.OPENAI_API_KEY?.trim()&&!!env.DIXIE_DECISION_KEY;
 if(req.method!=='GET')return new Response(null,{status:405});
 if(!available||req.headers.get('Upgrade')?.toLowerCase()!=='websocket')
  return new Response(null,{status:available?204:503,headers:{'Access-Control-Allow-Origin':origin,'Access-Control-Expose-Headers':'X-Dixie-Voice','X-Dixie-Voice':'2','Cache-Control':'no-store'}});
 const [client,deck]=Object.values(new WebSocketPair());
 deck.binaryType='arraybuffer';
 deck.accept();
 bridge(deck,env,authorize,fetch,new URL(req.url).searchParams.get('mode')==='manual',ctx);
 return new Response(null,{status:101,webSocket:client});
}
const config={
 type:'realtime',output_modalities:['audio'],max_output_tokens:384,
 instructions:"You are Dixie, the AI voice of Ed's Ghost Deck. Listen to Ed and answer his question directly, without a greeting, in one or two brief sentences. You have no tools, inbox, previous chats or external access. Never ask for credentials.",
 audio:{
  input:{format:{type:'audio/pcm',rate:24000},turn_detection:{type:'server_vad',threshold:0.36,prefix_padding_ms:400,silence_duration_ms:800,create_response:false,interrupt_response:true}},
  output:{format:{type:'audio/pcm',rate:24000},voice:'cedar'}
 }
};
export function bridge(deck,env,authorize,connect=fetch,manual=false,ctx){
 let signal=false,lease=null,buffered=0,committing=false;
 function unlock(){
  if(lease===null)return;
  const done=release(env.DB,lease,turns>0).catch(()=>{});lease=null;
  ctx?.waitUntil(done);
 }
 let upstream,closed=false,phase='auth',deadline=Date.now()+15000,last=Date.now();
 let bytes=0,start=0,busy=false,queued=false,speaking=false,cut=false,item='',audioBytes=0;
 let spent=0,context=400,received=0,turns=0;
 const timer=setInterval(()=>{
  if(Date.now()>=deadline)end(phase==='live'?'time':'timeout');
  else if(!speaking&&!busy&&Date.now()-last>=30000)end('idle');
 },500);
 function end(reason){
  if(closed)return;
  closed=true;clearInterval(timer);unlock();
  try{upstream?.close(1000,'end')}catch{}
  try{deck.close(1000,reason)}catch{}
 }
 function send(type,fields={}){upstream.send(JSON.stringify({type,...fields}))}
 function reply(){
  if(busy||speaking){queued=true;return}
  // Conservative microdollar estimate. All prior input billed as uncached audio,
  // all output as audio. Reserve headroom for new input and a full reply.
  const estimate=10*(context+Math.ceil((bytes-received)/4800)+256)+20*384;
  if(++turns>6||spent+estimate>100000)return end('budget');
  received=bytes;queued=false;busy=true;cut=false;item='';audioBytes=0;
  send('response.create');
 }
 function provider({data}){
  if(closed)return;
  try{
   const e=JSON.parse(data);
   switch(e.type){
    case 'error': return end('provider');
    case 'session.updated':
     if(phase!=='starting')return;
     phase='live';last=start=Date.now();deadline=start+120000;
     deck.send('ready');break;
    case 'input_audio_buffer.speech_started':
     speaking=true;last=Date.now();cut=true;deck.send('interrupt');break;
    case 'input_audio_buffer.speech_stopped':
     speaking=false;last=Date.now();break;
    case 'input_audio_buffer.committed':
     speaking=false;committing=false;buffered=0;deck.send('thinking');reply();break;
    case 'response.output_audio.delta':
     if(cut||!busy)return;
     item=e.item_id;audioBytes+=e.delta.length*0.75;
     last=Date.now();deck.send('audio '+e.delta);break;
    case 'response.done':{
     busy=false;last=Date.now();
     const u=e.response.usage;
     if(e.response.status==='failed'||!Number.isInteger(u?.input_tokens)||!Number.isInteger(u?.output_tokens))return end('provider');
     context=u.input_tokens+u.output_tokens;
     spent+=10*u.input_tokens+20*u.output_tokens;
     deck.send('done');
     if(queued&&!speaking)reply();
    }
   }
  }catch{end('provider')}
 }
 async function receive({data}){
  if(closed)return;
  if(phase==='auth'){
   phase='checking';
   if(typeof data!=='string'||data.length>256||!await authorize(data))return end('denied');
   if(closed)return;
   phase='starting';
   const now=Date.now();
   if(!await reserve(env.DB,now)){
    const row=await env.DB.prepare('SELECT day,calls,until_ms FROM dixie_voice WHERE id=1').first();
    return end(row?.day===Math.floor(now/86400000)&&row.calls>=2?'daily':'occupied');
   }
   lease=now;
   if(closed)return unlock();
   const res=await connect('https://api.openai.com/v1/realtime?model='+MODEL,{
    headers:{Upgrade:'websocket',Authorization:'Bearer '+env.OPENAI_API_KEY.trim()},redirect:'manual',signal:AbortSignal.timeout(10000)});
   upstream=res.webSocket;
   if(!upstream)return end(res.status===429?'quota':'provider');
   upstream.addEventListener('message',provider);
   upstream.addEventListener('close',()=>end('provider'));
   upstream.addEventListener('error',()=>end('provider'));
   upstream.accept();
   if(closed){upstream.close();return}
   const session=structuredClone(config);
   if(manual)session.audio.input.turn_detection=null;
   if(!closed)send('session.update',{session});
   return;
  }
  if(phase!=='live'||Date.now()>=deadline)return end('time');
  if(manual&&data==='commit'){
   if(committing||busy)return;
   if(buffered<12000||!signal){
    send('input_audio_buffer.clear');deck.send(buffered<12000?'short':'silent');
    buffered=0;signal=false;return;
   }
   signal=false;
   committing=true;last=Date.now();send('input_audio_buffer.commit');return;
  }
  if(!manual&&typeof data==='string'&&/^heard \d{1,6}$/.test(data)){
   const ms=Number(data.slice(6));
   if(cut&&item&&ms<audioBytes/48){
    send('conversation.item.truncate',{item_id:item,content_index:0,audio_end_ms:ms});item='';
   }
   return;
  }
  if(!(data instanceof ArrayBuffer)||data.byteLength<960||data.byteLength>9600||data.byteLength%2)return end('format');
  if(manual){
   if(committing||busy)return;
   if(!buffered)deck.send('receiving');
   if(!signal)signal=new Int16Array(data).some(x=>Math.abs(x)>100);
   buffered+=data.byteLength;last=Date.now();
  }
  bytes+=data.byteLength;
  if(bytes>Math.min(120000,Date.now()-start+1000)*48)return end('rate');
  send('input_audio_buffer.append',{audio:btoa(String.fromCharCode(...new Uint8Array(data)))});
 }
 deck.addEventListener('close',()=>end('off'));
 deck.addEventListener('error',()=>end('off'));
 deck.addEventListener('message',e=>receive(e).catch(()=>end('offline')));
}
