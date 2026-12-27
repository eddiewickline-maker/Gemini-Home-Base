// Ghost Deck messages are separate from the existing notebook/vault snapshot.
// Do not include credentials, account information, or private project contents in pings.
async function ensureInbox(db){
 await db.prepare('CREATE TABLE IF NOT EXISTS dixie_transmissions (id TEXT PRIMARY KEY, sender TEXT NOT NULL, project TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, kind TEXT NOT NULL, createdAt INTEGER NOT NULL)').run();
}
export async function sendTransmission(db,input){
 await ensureInbox(db);
 const item={id:crypto.randomUUID(),sender:input.sender,project:input.project??'',title:input.title,message:input.message,kind:input.kind??'message',createdAt:Date.now()};
 await db.prepare('INSERT INTO dixie_transmissions (id,sender,project,title,message,kind,createdAt) VALUES (?,?,?,?,?,?,?)').bind(item.id,item.sender,item.project,item.title,item.message,item.kind,item.createdAt).run();
 return item;
}
export async function listTransmissions(db,limit=30){
 await ensureInbox(db);
 const bounded=Number.isInteger(limit)?Math.max(1,Math.min(50,limit)):30;
 const {results}=await db.prepare('SELECT id,sender,project,title,message,kind,createdAt FROM dixie_transmissions ORDER BY createdAt DESC,id DESC LIMIT ?').bind(bounded).all();
 return {items:results};
}
