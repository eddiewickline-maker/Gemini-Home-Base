const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8'), script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const KEY='gemini_home_base_v2', OLD='gemini_home_base_v1';
function boot(entries={},fetch=async()=>{throw Error("Unexpected network request")}){
 class Node{
 constructor(tag='div'){this.tag=tag;this.children=[];this.handlers={};this.dataset={};this.value='';this.textContent='';this.attributes={};this.maxLength=200000}
 addEventListener(t,f){this.handlers[t]=f} append(...c){this.children.push(...c)} replaceChildren(...c){this.children=[...c]} setAttribute(n,v){this.attributes[n]=v}
 showModal(){this.open=true} close(){this.open=false}
 focus(){} setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b} select(){this.setSelectionRange(0,this.value.length)}
 setRangeText(s,a,b){this.value=this.value.slice(0,a)+s+this.value.slice(b);}
 }
 const elements=new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(x=>[x[1],new Node()]));
 const storage=new Map(Object.entries(entries).map(([k,v])=>[k,JSON.stringify(v)]));
 const context=vm.createContext({URL,TextEncoder,fetch,crypto:globalThis.crypto,structuredClone,document:{getElementById:id=>elements.get(id),createElement:t=>new Node(t),querySelectorAll:()=>[],addEventListener(){},visibilityState:"visible"},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},window:{addEventListener(){}},navigator:{clipboard:{writeText:async v=>{context.copied=v}}},location:{protocol:'https:'},setTimeout:()=>0,setInterval:()=>0,clearTimeout(){},confirm:()=>true});
 vm.runInContext(script,context);
 return {run:s=>vm.runInContext(s,context),get:id=>elements.get(id),storage,all:(node,fn)=>{const a=[];function walk(n){if(fn(n))a.push(n);n.children.forEach(walk)}walk(node);return a}};
}
const legacy={version:1,spaces:[{id:'sp_fiction',name:'Fiction',icon:'☕',color:'#e5a95c',subtitle:'Novels',motif:'lines'}],items:[{id:'chat',spaceId:'sp_fiction',type:'chat',title:'Existing chat',url:'https://gemini.google.com/app/example',tags:['tag'],notes:'Private notes',favorite:true,createdAt:'2025-01-01T00:00:00.000Z',updatedAt:'2025-02-01T00:00:00.000Z'},{id:'note',spaceId:'sp_fiction',type:'note',title:'Old note',url:'',tags:[],notes:'A *literal* note',favorite:false,createdAt:'2025-01-01T00:00:00.000Z'}]};
const json=(b,s)=>JSON.parse(b.run('JSON.stringify('+s+')'));
test('first open creates a separate Gemini workspace without dummy entries',()=>{let b=boot();assert.equal(b.run('state.version'),2);assert.equal(b.run('state.items.length'),0);assert.match(html,/href="https:\/\/gemini.google.com\/app"/);assert.doesNotMatch(html,/location\.replace/);assert.doesNotMatch(html,/cdn.tailwindcss|fonts.googleapis/);});
test('migration preserves actual legacy data, notes, metadata and leaves original disk unchanged',()=>{let b=boot({[OLD]:legacy});let v=json(b,'state');assert.equal(v.items.length,2);assert.equal(v.items[0].kind,'chat');assert.equal(v.items[0].note,'Private notes');assert.equal(v.items[0].favorite,true);assert.equal(v.items[0].created,Date.parse(legacy.items[0].createdAt));assert.equal(v.items[0].updatedAt,legacy.items[0].updatedAt);assert.equal(v.rooms[0].icon,'☕');assert.equal(v.rooms[0].subtitle,'Novels');assert.deepEqual(JSON.parse(b.storage.get(OLD)),legacy);assert.equal(b.storage.has(KEY),false);b.run('change(s=>{s.items[0].favorite=false})');assert.deepEqual(JSON.parse(b.storage.get(OLD)),legacy);assert.equal(boot({[OLD]:legacy,[KEY]:JSON.parse(b.storage.get(KEY))}).run('state.items[0].favorite'),false);});
test('new Gemini chat, bookmarks, generic project URLs and invalid URLs',()=>{let b=boot();const {get,run}=b;for(let [kind,url] of [['chat','https://gemini.google.com/app/abc'],['project','https://example.com/workspace'],['link','https://example.com/resource']]){run('openItem(null,'+JSON.stringify(kind)+')');get('titleField').value=kind;get('urlField').value=url;get('itemForm').handlers.submit({preventDefault(){}});assert.equal(run('state.items[0].kind'),kind);assert.equal(run('state.items[0].url'),url)}run("openItem(null,'link')");get('titleField').value='bad';get('urlField').value='javascript:alert(1)';get('itemForm').handlers.submit({preventDefault(){}});assert.equal(run('state.items.length'),3);assert.match(get('itemError').textContent,/valid HTTP/);});
test('notebook formats and previews selections and round-trips Markdown',async()=>{const b=boot(),{get,run,all}=b;get('openNotebook').onclick();assert.equal(run('view'),null);run("openItem(null,'note')");assert.equal(get('noteToolbar').hidden,false);get('titleField').value='Chapter idea';let f=get('noteField');f.value='A quiet thought.\n\nSecond paragraph.';f.setSelectionRange(2,7);get('formatItalic').onclick();assert.equal(f.value,'A *quiet* thought.\n\nSecond paragraph.');get('togglePreview').onclick();assert.ok(all(get('notePreview'),n=>n.tag==='em'&&n.textContent==='quiet').length);await get('copyMarkdown').onclick();assert.equal(run('copied'),f.value);get('itemForm').handlers.submit({preventDefault(){}});let saved=JSON.parse(b.storage.get(KEY));assert.equal(saved.items[0].format,'markdown');assert.equal(saved.items[0].note,f.value);assert.equal(boot({[KEY]:saved}).run('state.items[0].format'),'markdown');});
test('preview only constructs text nodes, not executable markup',()=>{const b=boot();b.run('renderMarkdown(document.getElementById("notePreview"),"<img src=x onerror=alert(1)>\\n\\n***both***")');assert.equal(b.all(b.get('notePreview'),n=>n.tag==='img').length,0);assert.ok(b.all(b.get('notePreview'),n=>n.textContent==='<img src=x onerror=alert(1)>').length);assert.ok(b.all(b.get('notePreview'),n=>n.tag==='br').length);});
test('backup merge preserves existing and changed incoming items without collisions',()=>{let b=boot({[OLD]:legacy});let original=json(b,'state'), incoming=structuredClone(original);incoming.items[0].note='Different content';let merged=json(b,'mergeBackup(state,'+JSON.stringify(incoming)+')');assert.equal(merged.rooms.length,original.rooms.length);assert.equal(merged.items.length,3);assert.equal(merged.items[0].note,'Private notes');assert.ok(merged.items.some(i=>i.note==='Different content'));assert.equal(new Set(merged.items.map(i=>i.id)).size,3);});
test('corrupt existing data cannot be silently overwritten',()=>{let b=boot({[OLD]:{version:1,spaces:[],items:[]}});assert.equal(b.run('storageError'),true);assert.equal(b.run("change(s=>s.rooms.push({id:'new',name:'New',icon:'✦'}))"),false);assert.equal(b.storage.has(KEY),false);});



test('Dixie sync merges first upload, pulls remote changes, and pauses on overlapping edits',async()=>{
 let remote={revision:0,state:{version:2,rooms:[{id:'sp_fiction',name:'Literary Fiction',icon:'📖'}],items:[]}},calls=0, key='test-only-key-not-a-real-secret-000000';
 let b=boot({},async(url,opts)=>{calls++;assert.match(url,/workers.dev\/api\/state$/);assert.equal(opts.headers.Authorization,'Bearer '+key);if(opts.method==='PUT'){let data=JSON.parse(opts.body);if(data.revision!==remote.revision)return {ok:false,status:409,json:async()=>({error:'Conflict'})};remote={revision:remote.revision+1,state:data.state}}return {ok:true,status:200,json:async()=>structuredClone(remote)}});
 b.run("change(s=>s.items.push({id:'local',room:'sp_notebook_writing',kind:'note',title:'Local note',note:'*keep*',tags:[],favorite:false,created:1,url:'',format:'markdown'}))");
 assert.equal(calls,0);b.run("syncKey="+JSON.stringify(key));await b.run("syncVault(true)");assert.equal(remote.state.items[0].title,'Local note');
 assert.ok(!Array.from(b.storage.values()).some(x=>x.includes(key)));
 remote.state.items[0].title='Gemini edit';remote.revision++;await b.run("syncVault(true)");assert.equal(b.run("state.items[0].title"),'Gemini edit');
 b.run("change(s=>s.items[0].title='Phone edit')");remote.state.items[0].title='Another Gemini edit';remote.revision++;
 await b.run("syncVault(false)");assert.equal(b.run("state.items[0].title"),'Phone edit');assert.equal(remote.state.items[0].title,'Another Gemini edit');
 await b.run("syncVault(true)");assert.equal(remote.state.items.length,2);assert.equal(b.run("state.items.length"),2);
});

test('notebook spaces are added once, keeping saved data and sync metadata intact',()=>{
 const saved={version:2,rooms:[{id:'original',name:'My existing space',icon:'✦'},{id:'same-name',name:'Writing notes',icon:'🖋'}],items:[{id:'r',room:'original',kind:'project',title:'Rook Art',url:'https://gemini.google.com/app/example',note:'keep',tags:[],favorite:true,created:1}]};
 const key='gemini_home_base_notebook_spaces_v1',meta='gemini_dixie_sync_meta_v1';
 const b=boot({[KEY]:saved,[meta]:{revision:7,hash:'old-hash'}});
 assert.deepEqual(json(b,'state.items'),saved.items);
 assert.deepEqual(json(b,'state.rooms.slice(0,2)'),saved.rooms);
 assert.deepEqual(json(b,'state.rooms.map(r=>r.name)'),['My existing space','Writing notes','House projects','Work notes','RX and diet','Game Art']);
 assert.equal(b.storage.get(key),'true');
 assert.deepEqual(JSON.parse(b.storage.get(meta)),{revision:7,hash:'old-hash'});
 b.run("change(s=>{s.rooms=s.rooms.filter(r=>r.name!=='Game Art')})");
 const reloaded=boot({[KEY]:JSON.parse(b.storage.get(KEY)),[key]:true});
 assert.ok(!json(reloaded,'state.rooms').some(r=>r.name==='Game Art'));
 assert.ok(json(boot(),'state.rooms').some(r=>r.name==='Game Art'));
});
test('private Notebook URLs can be saved as project workspaces without rewriting the address',()=>{
 const b=boot();b.run("openItem(null,'project')");
 b.get('titleField').value='Game Art notebook';
 b.get('urlField').value='https://notebook.google.com/notebook/example';
 b.get('roomField').value='sp_notebook_art';
 b.get('itemForm').handlers.submit({preventDefault(){}});
 assert.equal(b.run('state.items[0].url'),'https://notebook.google.com/notebook/example');
 assert.equal(b.run('state.items[0].room'),'sp_notebook_art');
});

test('cleanup removes only empty original default spaces, keeps notes, renamed rooms, and notebook spaces',()=>{
 const rooms=[{id:'sp_fiction',name:'Literary Fiction',icon:'📖'},{id:'sp_gamedev',name:'2D Game Dev',icon:'🕹️'},{id:'sp_garage',name:'Garage & Repairs',icon:'🔧'},{id:'sp_electronics',name:'My electronics',icon:'⚡'},{id:'sp_vintage',name:'Vintage & Odds',icon:'🧭'},{id:'sp_notebook_art',name:'Game Art',icon:'🗺️'},{id:'custom',name:'Custom space',icon:'✦'}];
 const saved={version:2,rooms,items:[{id:'keep',room:'sp_fiction',kind:'note',title:'First Transmission',note:'Keep',tags:[],favorite:false,created:1,url:''}]};
 const b=boot({[KEY]:saved,gemini_home_base_notebook_spaces_v1:true});
 assert.deepEqual(json(b,'state.rooms.map(r=>r.id)'),['sp_fiction','sp_electronics','sp_notebook_art','custom']);
 assert.deepEqual(json(b,'state.items'),saved.items);
 assert.equal(b.storage.get('gemini_home_base_old_empty_spaces_v1'),'true');
 assert.deepEqual(json(boot(),'state.rooms.map(r=>r.name)'),['Writing notes','House projects','Work notes','RX and diet','Game Art']);
});
test('first sync cleanup preserves remotely occupied old spaces and removes only their empty peers',async()=>{
 const room=(id,name)=>({id,name,icon:'✦'});
 let remote={revision:2,state:{version:2,rooms:[room('sp_garage','Garage & Repairs'),room('sp_vintage','Vintage & Odds')],items:[{id:'remote',room:'sp_garage',kind:'note',title:'Remote note',note:'Keep',tags:[],favorite:false,created:1,url:''}]}};
 const b=boot({},async(url,opts)=>{if(opts.method==='PUT'){let data=JSON.parse(opts.body);remote={revision:remote.revision+1,state:data.state}}return{ok:true,json:async()=>structuredClone(remote)}});
 b.run("syncKey='test-only-key-not-real-00000000000'");
 await b.run('syncVault(true)');
 assert.ok(remote.state.rooms.some(r=>r.id==='sp_garage'));
 assert.ok(!remote.state.rooms.some(r=>r.id==='sp_vintage'));
 assert.equal(remote.state.items[0].title,'Remote note');
 assert.equal(b.storage.get('gemini_home_base_old_empty_spaces_synced_v1'),'true');
});
test('Deep Signal cartridges use actual entry counts and retain navigation',()=>{
 const b=boot();
 const cards=()=>b.all(b.get('content'),n=>n.className==='room');
 assert.equal(cards().length,5);
 assert.equal(b.all(cards()[0],n=>n.className==='cartridge-led occupied').length,0);
 b.run("change(s=>s.items.push({id:'signal',room:'sp_notebook_writing',kind:'note',title:'Signal',note:'keep',tags:[],favorite:false,created:1,url:''}))");
 assert.equal(b.all(cards()[0],n=>n.className==='cartridge-led occupied').length,1);
 assert.match(cards()[0].attributes['aria-label'],/1 saved/);
 cards()[0].handlers.click();assert.equal(b.run('view'),'sp_notebook_writing');
 assert.equal(b.get('primaryNav').children.length,3);
});
