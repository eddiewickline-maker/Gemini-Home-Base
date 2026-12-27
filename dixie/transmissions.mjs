// Ghost Deck messages are separate from the existing notebook/vault snapshot.
// Existing rows are retained; only new messages receive authenticated-channel metadata.
async function ensureInbox(db){
 await db.prepare('CREATE TABLE IF NOT EXISTS dixie_transmissions (id TEXT PRIMARY KEY, sender TEXT NOT NULL, project TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, kind TEXT NOT NULL, createdAt INTEGER NOT NULL)').run();
 await db.prepare('CREATE TABLE IF NOT EXISTS dixie_transmission_identity (id TEXT PRIMARY KEY, platform TEXT NOT NULL, callsign TEXT)').run();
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
 return item;
}
export async function listTransmissions(db,limit=30){
 await ensureInbox(db);
 const bounded=Number.isInteger(limit)?Math.max(1,Math.min(50,limit)):30;
 const {results}=await db.prepare('SELECT t.id,t.sender,t.project,t.title,t.message,t.kind,t.createdAt,i.platform,i.callsign FROM dixie_transmissions t LEFT JOIN dixie_transmission_identity i ON i.id=t.id ORDER BY t.createdAt DESC,t.id DESC LIMIT ?').bind(bounded).all();
 return {items:results};
}
