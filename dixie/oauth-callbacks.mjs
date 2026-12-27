// Keep the existing Google allowlist and add only Claude's documented callback.
const googleHosts=new Set(['oauth-redirect.googleusercontent.com','oauth-redirect-sandbox.googleusercontent.com','oauth-redirect-test.googleusercontent.com']);
const claudeCallback='https://claude.ai/api/mcp/auth_callback';

// Authorization requests must use the exact Claude URL. Only the generated
// OAuth response may append its code/state query parameters.
export function callbackProvider(value,response=false){
 if(typeof value!=='string')return null;
 try{
  const u=new URL(value);
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash)return null;
  if(value===claudeCallback||(response&&value.startsWith(claudeCallback+'?')&&u.origin==='https://claude.ai'&&u.pathname==='/api/mcp/auth_callback'))return 'Claude';
  if(googleHosts.has(u.hostname)&&/^\/(r|a)\/.+/.test(u.pathname))return 'Gemini';
 }catch{}
 return null;
}
