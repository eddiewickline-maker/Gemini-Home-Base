const test=require('node:test'),assert=require('node:assert/strict');
test('vault validates cards and preserves Markdown edits',async()=>{
 const {defaults,validate,addItem,updateItem}=await import('../dixie/store.mjs');const state=defaults();
 const saved=addItem(state,{room:'sp_fiction',title:'Idea',kind:'note',note:'*italic*'});assert.equal(saved.format,'markdown');
 const updated=updateItem(state,saved.id,{title:'Changed'});assert.equal(updated.note,'*italic*');assert.equal(updated.title,'Changed');
 assert.throws(()=>addItem(defaults(),{room:'missing',title:'Idea',kind:'note'}));assert.throws(()=>addItem(defaults(),{room:'sp_fiction',title:'Unsafe',kind:'link',url:'javascript:alert(1)'}));
 assert.equal(validate(state).items.length,1);
});
