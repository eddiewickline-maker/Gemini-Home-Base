import {InputError} from './store.mjs';

export const MAX_IMAGE_BASE64=4*Math.ceil(2*1024*1024/3);
const DEFAULT_MODEL='gpt-6.1-terra', DEFAULT_LIMIT=20;
const URL_BASE='https://api.openai.com/v1/responses';
const JOB_TTL=9*60_000, WAIT_MS=40_000;
const pending=r=>['queued','in_progress'].includes(r.status);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function config(env){
 if(typeof env.OPENAI_API_KEY!=='string'||!env.OPENAI_API_KEY.trim())throw new InputError('GPT is not configured. Add OPENAI_API_KEY as a Worker Secret.');
 const model=env.OPENAI_MODEL||DEFAULT_MODEL;
 const limit=env.GPT_DAILY_LIMIT===undefined?DEFAULT_LIMIT:Number(env.GPT_DAILY_LIMIT);
 if(!/^[a-zA-Z0-9._-]{1,100}$/.test(model)||!Number.isInteger(limit)||limit<1||limit>1000)throw new InputError('GPT server configuration is invalid.');
 return {model,limit,key:env.OPENAI_API_KEY};
}
function jpeg(value){
 if(typeof value!=='string'||value.length>MAX_IMAGE_BASE64||value.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw new InputError('Images must be base64 JPEGs of at most 2 MiB each.');
 let raw;try{raw=atob(value)}catch{throw new InputError('Invalid base64 JPEG.')}
 if(raw.length<4||raw.length>2*1024*1024||raw.charCodeAt(0)!==255||raw.charCodeAt(1)!==216||raw.charCodeAt(2)!==255||raw.charCodeAt(raw.length-2)!==255||raw.charCodeAt(raw.length-1)!==217)throw new InputError('Images must be JPEG files of at most 2 MiB each.');
 return 'data:image/jpeg;base64,'+value;
}
export function buildInput({question,context,images=[]}){
 if(typeof question!=='string'||!question.trim()||question.length>8000||typeof context!=='string'||context.length>24000||!Array.isArray(images)||images.length>4)throw new InputError('Provide a question, context, and at most four JPEGs.');
 return [{role:'user',content:[{type:'input_text',text:'Question:\n'+question+'\n\nContext (parts, readings, and attempts):\n'+context},...images.map(image=>({type:'input_image',image_url:jpeg(image),detail:'high'}))]}];
}
async function init(db){
 await db.prepare('CREATE TABLE IF NOT EXISTS dixie_gpt_quota (day TEXT PRIMARY KEY, calls INTEGER NOT NULL)').run();
 await db.prepare('CREATE TABLE IF NOT EXISTS dixie_gpt_jobs (id TEXT PRIMARY KEY, response_id TEXT NOT NULL, owner_epoch TEXT NOT NULL, expires INTEGER NOT NULL)').run();
}
async function reserve(db,limit,now){
 const day=new Date(now).toISOString().slice(0,10);
 await db.prepare('DELETE FROM dixie_gpt_quota WHERE day < ?').bind(new Date(now-7*86400000).toISOString().slice(0,10)).run();
 const result=await db.prepare('INSERT INTO dixie_gpt_quota (day,calls) VALUES (?,1) ON CONFLICT(day) DO UPDATE SET calls=calls+1 WHERE calls < ?').bind(day,limit).run();
 if(result.meta.changes!==1)throw new InputError('Daily GPT call limit reached (resets at midnight UTC).');
}
async function request(cfg,fetcher,method,id,body,ms){
 const url=id?URL_BASE+'/'+encodeURIComponent(id):URL_BASE;
 let r;
 try{
  r=await fetcher(url,{method,headers:{Authorization:'Bearer '+cfg.key,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'manual',signal:AbortSignal.timeout(Math.max(1,ms))});
  // Older Workers compatibility dates reject redirect:'error' before sending.
  // Manual mode never forwards our Authorization header; fail closed on every 3xx.
  if(r.status>=300&&r.status<400)throw new InputError('GPT API returned an unexpected redirect.');
  if(!r.ok){
   if(r.status===404&&method==='GET')throw new InputError('GPT job has expired or is no longer available.');
   if(r.status===401||r.status===403)throw new InputError('GPT API authorization failed. Check the Worker secret and project access.');
   if(r.status===429)throw new InputError('GPT API quota or rate limit reached.');
   throw new InputError('GPT API request failed. Try again later.');
  }
  const data=await r.json();
  if(!data||typeof data.id!=='string'||!/^resp_[A-Za-z0-9_-]+$/.test(data.id)||typeof data.status!=='string'||(id&&id!==data.id))throw new InputError('GPT returned an invalid response.');
  return data;
 }catch(e){
  if(e instanceof InputError)throw e;
  throw new InputError('GPT API did not respond. Try again later.');
 }
}
function answer(r){
 if(r.status!=='completed'&&r.status!=='incomplete')throw new InputError('GPT could not complete this job.');
 const text=(r.output??[]).filter(o=>o.type==='message').flatMap(o=>o.content??[]).map(c=>c.type==='output_text'?c.text:c.type==='refusal'?c.refusal:'').filter(t=>typeof t==='string'&&t).join('\n');
 if(!text)throw new InputError('GPT returned no text answer.');
 if(typeof r.model!=='string'||!r.model)throw new InputError('GPT returned no model identifier.');
 return {status:r.status==='completed'?'completed':'incomplete',answer:text,model:r.model};
}
const jobResult=id=>({status:'pending',job_id:id});
export async function askGpt(env,ownerEpoch,args,{fetcher=fetch,now=Date.now,wait=sleep,waitMs=WAIT_MS}={}){
 const deadline=now()+waitMs,cfg=config(env),input=buildInput(args);
 const db=env.DB.withSession('first-primary');
 await init(db);await db.prepare('DELETE FROM dixie_gpt_jobs WHERE expires <= ?').bind(now()).run();
 await reserve(db,cfg.limit,now());
 // OpenAI performs the long-running inference independently of the Worker.
 // No prompt, image, answer or API key is written to Dixie storage.
 let r=await request(cfg,fetcher,'POST',null,{model:cfg.model,input,background:true,store:false,max_output_tokens:4096,instructions:'Give concise, practical troubleshooting advice. Keep observations separate from assumptions. If equipment-specific procedures are uncertain, say so; do not invent readings, wiring details, or requirements. Flag safety-critical steps and recommend manufacturer documentation where needed.'},Math.max(1,deadline-now()));
 if(!pending(r))return answer(r);
 const id=crypto.randomUUID();
 await db.prepare('INSERT INTO dixie_gpt_jobs (id,response_id,owner_epoch,expires) VALUES (?,?,?,?)').bind(id,r.id,ownerEpoch,now()+JOB_TTL).run();
 while(deadline-now()>2000){
  await wait(1500);
  const remaining=deadline-now();
  if(remaining<=0)break;
  try{r=await request(cfg,fetcher,'GET',r.id,null,Math.min(remaining,5000))}catch{return jobResult(id)}
  if(!pending(r))return answer(r);
 }
 return jobResult(id);
}
export async function getGptAnswer(env,ownerEpoch,id,{fetcher=fetch,now=Date.now}={}){
 if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw new InputError('Invalid GPT job ID.');
 const cfg=config(env),db=env.DB.withSession('first-primary');
 await init(db);
 const job=await db.prepare('SELECT response_id FROM dixie_gpt_jobs WHERE id=? AND owner_epoch=? AND expires>?').bind(id,ownerEpoch,now()).first();
 if(!job)throw new InputError('GPT job not found or expired.');
 const r=await request(cfg,fetcher,'GET',job.response_id,null,10000);
 return pending(r)?jobResult(id):answer(r);
}
