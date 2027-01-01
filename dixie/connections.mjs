// Recent Connections is a bounded, metadata-only snapshot, not a transmission or vault item.
import {InputError} from './store.mjs';

const MAX_ITEMS=10;
const MAX_INPUT=50;
const THREAD=/^https:\/\/chatgpt\.com\/(?:g\/g-[a-z0-9_-]+\/)?c\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/?$/i;
const fail=()=>{throw new InputError('Invalid conversation metadata')};
const only=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>keys.includes(key));

function timestamp(value){
 // Accept the Android contract: ISO 8601 with a timezone, or Unix seconds/milliseconds.
 const iso=typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value);
 const t=typeof value==='number'?(value<1e11?value*1000:value):iso?Date.parse(value):NaN;
 if(!Number.isFinite(t)||t<=0||!Number.isFinite(new Date(t).getTime())||t>Date.now()+300000)fail();
 return new Date(t).toISOString();
}

export function normalizeConnections(value){
 if(!only(value,['items'])||!Array.isArray(value.items)||value.items.length>MAX_INPUT)fail();
 const byId=new Map();
 for(const entry of value.items){
  if(!only(entry,['title','url','updated_at'])||typeof entry.url!=='string'||entry.url.length>500||entry.url!==entry.url.trim())fail();
  const match=THREAD.exec(entry.url);
  if(!match)fail(); // No public shares, query strings, fragments, other hosts or credentials.
  if(entry.title!=null&&(typeof entry.title!=='string'||entry.title.length>150))fail();
  const title=(entry.title??'').replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
  const updated_at=timestamp(entry.updated_at), id=match[1].toLowerCase();
  const parsed=new URL(entry.url),url=parsed.origin+parsed.pathname.replace(/\/$/,'');
  const old=byId.get(id), next={title,url,updated_at};
  if(!old||Date.parse(updated_at)>Date.parse(old.updated_at))byId.set(id,{...next,title:title||old?.title||''});
  else if(!old.title&&title)old.title=title;
 }
 return [...byId.values()].sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at)||a.url.localeCompare(b.url)).slice(0,MAX_ITEMS);
}

// One row replaces the entire prior snapshot atomically. No historical copies,
// conversation bodies or provider tokens are recorded, and no inbox entry is created.
async function ensure(db){
 await db.prepare('CREATE TABLE IF NOT EXISTS dixie_recent_connections (id INTEGER PRIMARY KEY CHECK(id=1), items TEXT NOT NULL)').run();
}
export async function replaceConnections(db,value){
 const items=normalizeConnections(value);
 await ensure(db);
 await db.prepare('INSERT INTO dixie_recent_connections (id,items) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET items=excluded.items').bind(JSON.stringify(items)).run();
 return {count:items.length};
}
export async function listConnections(db,limit=MAX_ITEMS){
 await ensure(db);
 const row=await db.prepare('SELECT items FROM dixie_recent_connections WHERE id=1').first();
 return {items:row?JSON.parse(row.items).slice(0,limit):[]};
}
