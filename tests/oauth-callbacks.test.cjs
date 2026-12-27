const test=require('node:test'),assert=require('node:assert/strict');
test('allow only existing Gemini routes and the exact Claude redirect',async()=>{
 const {callbackProvider:p}=await import('../dixie/oauth-callbacks.mjs');
 const claude='https://claude.ai/api/mcp/auth_callback';
 assert.equal(p(claude),'Claude');
 assert.equal(p(claude+'?code=example&state=test',true),'Claude');
 assert.equal(p(claude+'?code=example'),null);
 for(const url of [
  'http://claude.ai/api/mcp/auth_callback',
  'https://claude.ai.evil.example/api/mcp/auth_callback',
  'https://evil.example/api/mcp/auth_callback',
  'https://claude.ai/api/mcp/auth_callback/',
  'https://claude.ai/api/mcp/other',
  'https://claude.ai:443/api/mcp/auth_callback',
  'https://claude.ai:444/api/mcp/auth_callback',
  'https://user@claude.ai/api/mcp/auth_callback',
  claude+'#fragment',claude+'?code=x#fragment',
  'https://oauth-redirect.googleusercontent.com/unknown',
  'https://oauth-redirect.googleusercontent.com.evil.example/r/test'
 ]){assert.equal(p(url),null,url);assert.equal(p(url,true),null,url)}
 for(const host of ['oauth-redirect.googleusercontent.com','oauth-redirect-sandbox.googleusercontent.com','oauth-redirect-test.googleusercontent.com']){
  assert.equal(p('https://'+host+'/r/test'),'Gemini');
  assert.equal(p('https://'+host+'/a/test?code=example',true),'Gemini');
 }
});
