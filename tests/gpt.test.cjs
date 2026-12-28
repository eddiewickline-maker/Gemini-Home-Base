const test=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
function localDb(){
 const sql=new DatabaseSync(':memory:');
 const db={withSession:()=>db,prepare(query){
  const stmt=sql.prepare(query);let args=[];
  return {bind(...values){args=values;return this},async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)||null}};
 }};
 return {db,sql};
}
const key='test-only-secret-not-a-real-key';
const input={question:'Panel trouble?',context:'24 V measured',images:['/9j//9k=']};
const response=(status='queued',id='resp_test')=>({id,status,model:'gpt-test-model',output:status==='completed'?[{type:'message',content:[{type:'output_text',text:'Check the manual.'}]}]:[]});
const json=obj=>new Response(JSON.stringify(obj),{status:200});
test('GPT validates images, and sends only specified user inputs',async()=>{
 const {buildInput}=await import('../dixie/gpt.mjs');
 assert.equal(buildInput(input)[0].content[1].image_url,'data:image/jpeg;base64,/9j//9k=');
 for(const images of [['https://example.com/a.jpg'],['AAAA'],Array(5).fill(input.images[0])])assert.throws(()=>buildInput({...input,images}));
 assert.throws(()=>buildInput({...input,question:' '}));
});
test('GPT immediate answer, persistent owner job, daily limit, and expiry',async()=>{
 const {askGpt,getGptAnswer}=await import('../dixie/gpt.mjs');
 const {db,sql}=localDb(), env={DB:db,OPENAI_API_KEY:key,GPT_DAILY_LIMIT:'2'};
 let clock=Date.UTC(2026,11,27),calls=0,polls=0,finished=false;
 const fetcher=async(url,opts)=>{
  assert.equal(opts.headers.Authorization,'Bearer '+key);
  assert.equal(opts.redirect,'manual');
  if(opts.method==='POST'){
   calls++;const body=JSON.parse(opts.body);assert.equal(body.background,true);assert.equal(body.store,false);
   assert.equal(body.model,'gpt-6.1-terra');assert.equal(body.input[0].content[1].type,'input_image');
   return json(response(calls!==2?'completed':'queued','resp_'+calls));
  }
  polls++;assert.equal(url,'https://api.openai.com/v1/responses/resp_2');
  return json(response(finished?'completed':'in_progress','resp_2'));
 };
 const deps={fetcher,now:()=>clock,wait:async ms=>{clock+=ms},waitMs:5000};
 const ready=await askGpt(env,'owner-a',input,deps);assert.deepEqual(ready,{status:'completed',answer:'Check the manual.',model:'gpt-test-model'});
 const job=await askGpt(env,'owner-a',input,deps);assert.equal(job.status,'pending');assert.ok(job.job_id);assert.ok(polls>0);
 assert.deepEqual(await getGptAnswer(env,'owner-a',job.job_id,deps),job);
 await assert.rejects(getGptAnswer(env,'owner-b',job.job_id,deps),/not found/);
 finished=true;assert.equal((await getGptAnswer(env,'owner-a',job.job_id,deps)).answer,'Check the manual.');
 await assert.rejects(askGpt(env,'owner-a',input,deps),/Daily GPT call limit/);assert.equal(calls,2);
 assert.equal(sql.prepare('SELECT calls FROM dixie_gpt_quota').get().calls,2);
 assert.ok(!JSON.stringify(sql.prepare('SELECT * FROM dixie_gpt_jobs').all()).includes(input.question));
 clock+=10*60_000;await assert.rejects(getGptAnswer(env,'owner-a',job.job_id,deps),/expired/);
 clock+=86400000;await askGpt(env,'owner-a',input,deps);assert.equal(calls,3);
 sql.close();
});
test('atomic quota does not allow concurrent over-limit submissions and hides provider errors',async()=>{
 const {askGpt}=await import('../dixie/gpt.mjs');const {db,sql}=localDb();
 const env={DB:db,OPENAI_API_KEY:key,GPT_DAILY_LIMIT:'1'};
 let calls=0;const fetcher=async()=>{calls++;return new Response('private provider error '+key,{status:500})};
 const settled=await Promise.allSettled([askGpt(env,'owner',input,{fetcher}),askGpt(env,'owner',input,{fetcher})]);
 assert.equal(calls,1);assert.ok(settled.every(r=>r.status==='rejected'&&!r.reason.message.includes(key)));
 assert.ok(settled.some(r=>/limit reached/.test(r.reason.message)));
 sql.close();
});
test('Field Service appears once in fresh and legacy saved vaults without losing existing cards',async()=>{
 const {defaults,read,addItem,write}=await import('../dixie/store.mjs');const {db,sql}=localDb();
 const data=defaults();assert.equal(data.rooms.filter(r=>r.id==='sp_field').length,1);
 data.rooms=data.rooms.filter(r=>r.id!=='sp_field');
 const item=addItem(data,{room:'sp_fiction',title:'Existing',kind:'note',note:'private'});
 sql.exec('CREATE TABLE vault_state (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, state TEXT NOT NULL)');
 sql.prepare('INSERT INTO vault_state VALUES (1,5,?)').run(JSON.stringify(data));
 const migrated=await read(db);assert.equal(migrated.revision,6);assert.equal(migrated.state.items[0].id,item.id);
 assert.equal(migrated.state.rooms.find(r=>r.id==='sp_field').name,'Field Service');
 assert.deepEqual(await read(db),migrated);
 const edit=structuredClone(migrated.state);edit.rooms=edit.rooms.filter(r=>r.id!=='sp_field');
 const saved=await write(db,6,edit);assert.ok(saved.state.rooms.some(r=>r.id==='sp_field'));
 sql.close();
});

test('GPT rejects upstream redirects without following them or exposing the destination',async()=>{
 const {askGpt}=await import('../dixie/gpt.mjs');const {db,sql}=localDb();
 let calls=0;
 const fetcher=async(url,opts)=>{
  calls++;assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(opts.redirect,'manual');
  return new Response(null,{status:307,headers:{Location:'https://untrusted.example/secret'}});
 };
 await assert.rejects(askGpt({DB:db,OPENAI_API_KEY:key},'owner',input,{fetcher}),e=>e.message==='GPT API returned an unexpected redirect.');
 assert.equal(calls,1);sql.close();
});
test('GPT fetch options work under the deployed Worker compatibility date',async()=>{
 const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
 const fs=require('node:fs'),path=require('node:path');
 const dir=fs.mkdtempSync(path.join(process.cwd(),'.dixie-gpt-runtime-'));
 let mf;
 try{
  for(const name of ['gpt.mjs','store.mjs'])fs.copyFileSync(path.join(__dirname,'../dixie',name),path.join(dir,name));
  fs.writeFileSync(path.join(dir,'entry.mjs'),`
import {askGpt} from './gpt.mjs';
export default {async fetch(request,env){
 try{
  const result=await askGpt(env,'test-owner',{question:'Test',context:''},{fetcher:async(url,opts)=>{
   // Construct the native workerd Request, not a Node fetch mock. On the
   // deployed compatibility date, redirect:'error' throws here.
   const outbound=new Request(url,opts);
   if(outbound.redirect!=='manual')throw Error('Unsafe redirect mode');
   return Response.json({id:'resp_runtime',status:'completed',model:'test-model',output:[{type:'message',content:[{type:'output_text',text:'Runtime check passed.'}]}]});
  }});
  return Response.json(result);
 }catch(e){return Response.json({error:e.message},{status:500})}
}};
`);
  mf=new Miniflare(convertV4MiniflareOptions({name:'gpt-runtime-test',modules:['entry.mjs','gpt.mjs','store.mjs'].map(name=>({type:'ESModule',path:path.join(dir,name),contents:fs.readFileSync(path.join(dir,name),'utf8')})),compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],bindings:{OPENAI_API_KEY:key}}));
  const result=await mf.dispatchFetch('https://127.0.0.1/');
  const body=await result.json();assert.equal(result.status,200,JSON.stringify(body));
  assert.equal(body.answer,'Runtime check passed.');
 }finally{if(mf)await mf.dispose();fs.rmSync(dir,{recursive:true,force:true})}
});
