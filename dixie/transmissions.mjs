// Ghost Deck messages are separate from the existing notebook/vault snapshot.
// Existing rows are retained; only new messages receive authenticated-channel metadata.
async function ensureInbox(db){
 await db.prepare('CREATE TABLE IF NOT EXISTS dixie_transmissions (id TEXT PRIMARY KEY, sender TEXT NOT NULL, project TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, kind TEXT NOT NULL, createdAt INTEGER NOT NULL)').run();
 await db.prepare('CREATE TABLE IF NOT EXISTS dixie_transmission_identity (id TEXT PRIMARY KEY, platform TEXT NOT NULL, callsign TEXT)').run();
 await db.prepare("CREATE TABLE IF NOT EXISTS dixie_transmission_decisions (id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('approved','denied')), decidedAt INTEGER NOT NULL, note TEXT NOT NULL)").run();
}
export async function sendTransmission(db,input,platform){
 if(!['Claude','Gemini','ChatGPT'].includes(platform))throw new Error('Unknown transmission platform');
 await ensureInbox(db);
 const callsign=input.callsign??(input.sender&&input.sender!==platform?input.sender:null);
 const item={id:crypto.randomUUID(),sender:platform,platform,callsign,project:input.project??'',title:input.title,message:input.message,kind:input.kind??'message',createdAt:Date.now()};
 await db.batch([
  db.prepare('INSERT INTO dixie_transmissions (id,sender,project,title,message,kind,createdAt) VALUES (?,?,?,?,?,?,?)').bind(item.id,item.sender,item.project,item.title,item.message,item.kind,item.createdAt),
  db.prepare('INSERT INTO dixie_transmission_identity (id,platform,callsign) VALUES (?,?,?)').bind(item.id,item.platform,item.callsign)
 ]);
 return {...item,status:item.kind==='decision'?'pending':null,decidedAt:null,note:null};
}
const fields="t.id,t.sender,t.project,t.title,t.message,t.kind,t.createdAt,i.platform,i.callsign,CASE WHEN t.kind='decision' THEN COALESCE(d.status,'pending') ELSE NULL END AS status,d.decidedAt,d.note";
const joins=" FROM dixie_transmissions t LEFT JOIN dixie_transmission_identity i ON i.id=t.id LEFT JOIN dixie_transmission_decisions d ON d.id=t.id";
export async function listTransmissions(db,limit=30){
 await ensureInbox(db);
 const bounded=Number.isInteger(limit)?Math.max(1,Math.min(50,limit)):30;
 const pending=" WHERE t.kind='decision' AND d.id IS NULL";
 const [recent,requests,count]=await db.batch([
  db.prepare('SELECT '+fields+joins+' ORDER BY t.createdAt DESC,t.id DESC LIMIT ?').bind(bounded),
  db.prepare('SELECT '+fields+joins+pending+' ORDER BY t.createdAt ASC,t.id ASC LIMIT 50'),
  db.prepare('SELECT COUNT(*) AS total'+joins+pending)
 ]);
 return {items:recent.results,pendingDecisions:requests.results,pendingCount:count.results[0].total};
}
// A single conditional insert makes owner decisions immutable, including concurrent requests.
export async function decideTransmission(db,{id,status,note=''}){
 await ensureInbox(db);
 const decidedAt=Date.now();
 const inserted=await db.prepare("INSERT INTO dixie_transmission_decisions (id,status,decidedAt,note) SELECT id,?,?,? FROM dixie_transmissions WHERE id=? AND kind='decision' ON CONFLICT(id) DO NOTHING").bind(status,decidedAt,note,id).run();
 const item=await db.prepare('SELECT '+fields+joins+' WHERE t.id=?').bind(id).first();
 if(!item||item.kind!=='decision')return {code:404,error:'Decision request not found'};
 if(inserted.meta.changes!==1)return {code:409,error:'Decision already recorded',item};
 return {code:200,item};
}
