// Dixie Flatline: intentionally fail-closed until private storage and authentication are provisioned.
const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const result=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
export default {async fetch(request){
 const path=new URL(request.url).pathname;
 if(request.method==='GET'&&(path==='/'||path==='/health'))return result({service:'Dixie Flatline',status:'setup-required',connected:false,message:'Worker deployed. Private database and authentication must be configured before connecting Gemini.'});
 if(path==='/mcp'||path.startsWith('/api/'))return result({error:'Private bridge is not configured yet.'},503);
 return result({error:'Not found'},404);
}};
