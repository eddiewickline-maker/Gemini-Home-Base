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
// Only fixed, recognized codes and our own messages may leave the Worker.
// Never echo provider messages, parameter paths, raw error codes or headers.
const providerErrors=new Map([
 ['credit_balance_exhausted','OpenAI credit balance exhausted. Check the paying API project balance before adding credits.'],
 ['insufficient_quota','OpenAI API quota unavailable. Check the API project billing, credits and spending limits.'],
 ['billing_not_active','OpenAI API billing is not active. Check the paying API project.'],
 ['billing_hard_limit_reached','OpenAI billing hard limit reached. Check the API project spending controls.'],
 ['organization_spend_limit_exceeded','OpenAI organization spending limit reached. Check organization limits.'],
 ['project_spend_limit_exceeded','OpenAI project spending limit reached. Check project limits.'],
 ['api_key_spend_limit_exceeded','OpenAI API key spending limit reached. Check key limits.'],
 ['rate_limit_exceeded','OpenAI request or token rate limit reached. Wait before trying again.'],
 ['slow_down','OpenAI requested slower traffic. Wait before trying again.'],
 ['model_not_found','OpenAI model unavailable or not enabled for this API project. Check model access and OPENAI_MODEL.'],
 ['model_access_denied','OpenAI model access denied. Check project model permissions.'],
 ['invalid_api_key','OpenAI rejected the API key. Check the Worker Secret and project access.'],
 ['insufficient_permissions','OpenAI denied API key permissions. Check project and key permissions.'],
 ['invalid_prompt','OpenAI rejected the prompt. Check the input before retrying.'],
 ['invalid_request_error','OpenAI rejected the request format or parameters.'],
 ['unsupported_parameter','OpenAI rejected an unsupported request parameter.'],
 ['invalid_value','OpenAI rejected a request parameter value.'],
 ['context_length_exceeded','OpenAI input exceeds the model context limit. Shorten the input.'],
 ['data_residency_mismatch','OpenAI data residency settings do not match the request. Check the API project configuration.'],
 ['bio_policy','OpenAI stopped the request due to a policy check. Do not automatically retry.'],
 ['vector_store_timeout','OpenAI reported a vector store timeout.'],
 ['image_too_small','OpenAI rejected an image that is too small.'],
 ['image_parse_error','OpenAI could not parse an image.'],
 ['image_content_policy_violation','OpenAI rejected an image due to a policy check.'],
 ['invalid_image_mode','OpenAI rejected the image mode.'],
 ['image_file_too_large','OpenAI rejected an oversized image file.'],
 ['unsupported_image_media_type','OpenAI rejected an unsupported image media type.'],
 ['empty_image_file','OpenAI rejected an empty image file.'],
 ['failed_to_download_image','OpenAI could not retrieve an image.'],
 ['image_file_not_found','OpenAI could not find an image file.'],
 ['invalid_image','OpenAI rejected an image. Check its format or size.'],
 ['invalid_image_format','OpenAI rejected an image format. Use a valid JPEG.'],
 ['image_too_large','OpenAI rejected an oversized image. Reduce its size.'],
 ['invalid_image_url','OpenAI rejected an image URL or data URL.'],
 ['invalid_base64_image','OpenAI rejected the base64 image encoding.'],
 ['content_policy_violation','OpenAI stopped the request due to a content policy check.'],
 ['misalignment_policy_violation','OpenAI stopped the request due to a policy check. Do not automatically retry.'],
 ['server_error','OpenAI reported an internal generation error. Try again later.'],
 ['server_is_overloaded','OpenAI reported a temporary server overload. Try again later.'],
 ['service_unavailable','OpenAI reported temporary service unavailability. Try again later.']
]);
const transientCodes=new Set(['rate_limit_exceeded','slow_down','server_error','server_is_overloaded','service_unavailable']);
class ProviderError extends InputError {
 constructor(message,retryable=false){super(message);this.retryable=retryable}
}
function knownProviderError(error){
 for(const code of [error?.code,error?.type]){
  if(typeof code==='string'&&providerErrors.has(code))return new ProviderError(providerErrors.get(code)+' ('+code+')',transientCodes.has(code));
 }
}
function httpFailure(status,error,method){
 const known=knownProviderError(error);if(known)return known;
 if(status===404&&method==='GET')return new ProviderError('GPT job has expired or is no longer available (HTTP 404).');
 if(status===401||status===403)return new ProviderError('GPT API authorization failed. Check the Worker secret and project access (HTTP '+status+').');
 if(status===429)return new ProviderError('OpenAI returned HTTP 429 without a recognized code. Billing, spending limits or rate limits may be responsible.',true);
 if(status===400||status===422)return new ProviderError('OpenAI rejected the request (HTTP '+status+', no recognized error code).');
 if(status>=500)return new ProviderError('OpenAI reported an upstream service error (HTTP '+status+', no recognized error code).',true);
 return new ProviderError('OpenAI API request failed (HTTP '+status+', no recognized error code).');
}
function incompleteReason(r){
 const reason=r.incomplete_details?.reason;
 if(reason==='max_output_tokens')return 'max_output_tokens';
 if(reason==='content_filter')return 'content_filter';
 return 'unknown';
}

async function request(cfg,fetcher,method,id,body,ms){
 const url=id?URL_BASE+'/'+encodeURIComponent(id):URL_BASE;
 let r;
 try{
  r=await fetcher(url,{method,headers:{Authorization:'Bearer '+cfg.key,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'manual',signal:AbortSignal.timeout(Math.max(1,ms))});
  // Older Workers compatibility dates reject redirect:'error' before sending.
  // Manual mode never forwards our Authorization header; fail closed on every 3xx.
  if(r.status>=300&&r.status<400)throw new ProviderError('GPT API returned an unexpected redirect.');
  if(!r.ok){
   let error;try{error=(await r.json())?.error}catch{}
   throw httpFailure(r.status,error,method);
  }
  let data;try{data=await r.json()}catch{throw new ProviderError('OpenAI returned an unreadable response. Try again later.',true)}
  if(!data||typeof data.id!=='string'||!/^resp_[A-Za-z0-9_-]+$/.test(data.id)||typeof data.status!=='string'||(id&&id!==data.id))throw new ProviderError('GPT returned an invalid response.');
  return data;
 }catch(e){
  if(e instanceof InputError)throw e;
  throw new ProviderError('GPT API did not respond. Try again later.',true);
 }
}
function answer(r){
 if(r.status==='failed')throw knownProviderError(r.error)??new InputError('OpenAI job failed (no recognized error code). Check API project usage and status; the cause is not confirmed.');
 if(r.status==='cancelled')throw new InputError('OpenAI job was cancelled before completion.');
 if(r.status!=='completed'&&r.status!=='incomplete')throw new InputError('OpenAI returned an unrecognized job status.');
 const text=(r.output??[]).filter(o=>o.type==='message').flatMap(o=>o.content??[]).map(c=>c.type==='output_text'?c.text:c.type==='refusal'?c.refusal:'').filter(t=>typeof t==='string'&&t).join('\n');
 if(!text){
  if(r.status==='incomplete')throw new InputError('OpenAI job was incomplete without a text answer ('+incompleteReason(r)+').');
  throw new InputError('GPT returned no text answer.');
 }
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
  try{r=await request(cfg,fetcher,'GET',r.id,null,Math.min(remaining,5000))}catch(e){if(e instanceof ProviderError&&!e.retryable)throw e;return jobResult(id)}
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
