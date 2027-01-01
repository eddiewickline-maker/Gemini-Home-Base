const {test}=require('node:test');
const assert=require('node:assert/strict');
const url=n=>'https://chatgpt.com/c/00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const at='2026-01-02T10:00:00Z';
test('recent feed keeps latest ten distinct conversations and only metadata',async()=>{
 const {normalizeConnections}=await import('../dixie/connections.mjs');
 const items=Array.from({length:12},(_,i)=>({url:url(i+1),updated_at:Date.parse(at)+i*1000}));
 items.push({title:'Known title',url:url(12),updated_at:at});
 const out=normalizeConnections({items});
 assert.equal(out.length,10);
 assert.deepEqual(out[0],{title:'Known title',url:url(12),updated_at:new Date(Date.parse(at)+11000).toISOString()});
 assert.ok(!out.some(i=>i.url===url(1)||i.url===url(2)));
 assert.deepEqual(normalizeConnections({items:[]}),[]);
});
test('recent feed rejects invalid URLs, timestamps, and any additional fields',async()=>{
 const {normalizeConnections}=await import('../dixie/connections.mjs');
 for(const item of [
  {url:url(1).replace('/c/','/share/'),updated_at:at},
  {url:url(1).replace('chatgpt.com','chatgpt.com.example.test'),updated_at:at},
  {url:url(1).replace('chatgpt.com','fake@chatgpt.com'),updated_at:at},
  {url:url(1)+'#fragment',updated_at:at},{url:url(1)+'\n',updated_at:at},
  {url:url(1),updated_at:NaN},{url:url(1),updated_at:0},{url:url(1),updated_at:'yesterday'},
  {url:url(1),updated_at:at,title:123},{url:url(1),updated_at:at,text:'message content'}
 ])assert.throws(()=>normalizeConnections({items:[item]}),/Invalid conversation metadata/);
 assert.throws(()=>normalizeConnections({items:[],extra:'not metadata'}),/Invalid conversation metadata/);
});
