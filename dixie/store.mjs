const MAX_BYTES=1_000_000;
const fieldSpace=()=>({id:'sp_field',name:'Field Service',icon:'🛠️'});
export const defaults=()=>({version:2,rooms:[{id:'sp_fiction',name:'Literary Fiction',icon:'📖'},{id:'sp_gamedev',name:'2D Game Dev',icon:'🕹️'},{id:'sp_garage',name:'Garage & Repairs',icon:'🔧'},{id:'sp_electronics',name:"Kids' Electronics",icon:'⚡'},{id:'sp_vintage',name:'Vintage & Odds',icon:'🧭'},fieldSpace()],items:[]});
export class InputError extends Error {}
const fail=m=>{throw new InputError(m)};
const text=(x,n)=>typeof x==='string'&&x.length<=n;
const nonempty=(x,n)=>text(x,n)&&x.trim().length>0;
const safeUrl=s=>{if(!nonempty(s,4096))fail('Enter a valid HTTP or HTTPS URL.');try{const u=new URL(s);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)throw Error();return u.href}catch{fail('Enter a valid HTTP or HTTPS URL without credentials.')}};
export function validate(state){
 if(!state||state.version!==2||!Array.isArray(state.rooms)||!Array.isArray(state.items)||!state.rooms.length||state.rooms.length>200||state.items.length>10000)fail('Invalid vault state.');
 const rooms=new Set(),ids=new Set();
 const normalized={version:2,rooms:state.rooms.map(r=>{
  if(!r||!nonempty(r.id,100)||['all','favorites'].includes(r.id)||rooms.has(r.id)||!nonempty(r.name,300)||!text(r.icon,20))fail('Invalid space.');
  rooms.add(r.id);const out={id:r.id,name:r.name,icon:r.icon};
  for(const k of ['color','subtitle','motif'])if(text(r[k],1000))out[k]=r[k];return out;
 }),items:state.items.map(i=>{
  if(!i||!nonempty(i.id,100)||ids.has(i.id)||!rooms.has(i.room)||!['chat','project','link','note'].includes(i.kind)||!nonempty(i.title,500)||!text(i.note,200000)||!Array.isArray(i.tags)||i.tags.length>200||!i.tags.every(t=>text(t,300))||typeof i.favorite!=='boolean'||!Number.isFinite(i.created))fail('Invalid card or note.');
  ids.add(i.id);
  return {id:i.id,room:i.room,kind:i.kind,title:i.title,note:i.note,tags:i.tags,favorite:i.favorite,created:i.created,url:i.kind==='note'?'':safeUrl(i.url),...(i.kind==='note'&&i.format==='markdown'?{format:'markdown'}:{}),...(text(i.updatedAt,100)?{updatedAt:i.updatedAt}:{})};
 })};
 if(new TextEncoder().encode(JSON.stringify(normalized)).length>MAX_BYTES)fail('Vault size limit reached (1 MB); export a backup before trimming.');
 return normalized;
}
export async function init(db){
 await db.prepare('CREATE TABLE IF NOT EXISTS vault_state (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, state TEXT NOT NULL)').run();
 await db.prepare('INSERT OR IGNORE INTO vault_state (id, revision, state) VALUES (1, 0, ?)').bind(JSON.stringify(defaults())).run();
 // Existing owner vaults receive the new space without replacing their cards,
 // custom spaces, or concurrent edits. The revision advances only on insertion.
 await db.prepare("UPDATE vault_state SET state=json_insert(state,'$.rooms[#]',json(?)), revision=revision+1 WHERE id=1 AND NOT EXISTS (SELECT 1 FROM json_each(vault_state.state,'$.rooms') WHERE json_extract(value,'$.id')='sp_field') AND json_array_length(state,'$.rooms')<200 AND length(CAST(json_insert(state,'$.rooms[#]',json(?)) AS BLOB))<=?").bind(JSON.stringify(fieldSpace()),JSON.stringify(fieldSpace()),MAX_BYTES).run();
}
export async function read(db){
 await init(db);
 const row=await db.prepare('SELECT revision, state FROM vault_state WHERE id=1').first();
 return {revision:row.revision,state:validate(JSON.parse(row.state))};
}
export async function write(db,revision,state){
 if(!Number.isSafeInteger(revision)||revision<0)fail('Invalid revision.');
 const data=validate(state);
 if(!data.rooms.some(r=>r.id==='sp_field')){data.rooms.push(fieldSpace());validate(data);}
 const result=await db.prepare('UPDATE vault_state SET state=?, revision=revision+1 WHERE id=1 AND revision=?').bind(JSON.stringify(data),revision).run();
 return result.meta.changes===1?{revision:revision+1,state:data}:null;
}
export async function mutate(db,fn){
 for(let n=0;n<4;n++){const current=await read(db);const state=structuredClone(current.state);const value=fn(state);const committed=await write(db,current.revision,state);if(committed)return value;}
 fail('The vault changed concurrently; please retry.');
}
export function addItem(state,input){
 if(!state.rooms.some(r=>r.id===input.room))fail('Unknown room. List spaces first.');
 const kind=input.kind;
 const now=Date.now(), item={id:crypto.randomUUID(),room:input.room,kind,title:input.title,note:input.note??'',tags:input.tags??[],favorite:input.favorite??false,created:now,updatedAt:new Date(now).toISOString(),url:kind==='note'?'':safeUrl(input.url),...(kind==='note'?{format:'markdown'}:{})};
 state.items.push(item);validate(state);return item;
}
export function updateItem(state,id,patch){
 const item=state.items.find(i=>i.id===id);if(!item)fail('Card or note not found.');
 for(const k of ['room','title','note','tags','favorite','url'])if(Object.hasOwn(patch,k))item[k]=patch[k];
 if(item.kind==='note'){item.url='';if(Object.hasOwn(patch,'note'))item.format='markdown';}
 item.updatedAt=new Date().toISOString();validate(state);return item;
}
