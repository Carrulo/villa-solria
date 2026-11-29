// Teste ponta a ponta do servidor MCP (docs/mcp-villa.md).
// node scripts/mcp-e2e.mjs http://localhost:3000 .env.local '[["reservas",{}]]'
// Assina o código de autorização com MCP_OAUTH_SECRET do .env (simula a aprovação do dono).
import fs from 'node:fs'; import crypto from 'node:crypto';
const BASE = process.argv[2] || 'http://localhost:3000';
const envFile = process.argv[3];
const env = Object.fromEntries(fs.readFileSync(envFile,'utf8').split('\n').filter(l=>l.includes('=')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1)]));
const b64 = (b) => Buffer.from(b).toString('base64url');
const sign = (typ, p) => { const body = b64(JSON.stringify({...p, typ})); return body + '.' + b64(crypto.createHmac('sha256', env.MCP_OAUTH_SECRET).update(typ+'.'+body).digest()); };
const out = (k, v) => console.log('##', k, typeof v === 'string' ? v : JSON.stringify(v));

out('AS meta', await (await fetch(BASE + '/.well-known/oauth-authorization-server')).json());
out('PRM', await (await fetch(BASE + '/.well-known/oauth-protected-resource/api/mcp')).json());
let r = await fetch(BASE + '/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
out('no-token', r.status + ' ' + r.headers.get('www-authenticate'));
r = await fetch(BASE + '/api/mcp', { method: 'POST', headers: { authorization: 'Bearer forged.x', 'content-type': 'application/json' }, body: '{}' });
out('forged', r.status);

r = await fetch(BASE + '/api/mcp/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }) });
out('register evil', r.status);
r = await fetch(BASE + '/api/mcp/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Teste', redirect_uris: ['http://localhost:6274/oauth/callback'] }) });
const client = await r.json(); out('register ok', r.status);
const verifier = b64(crypto.randomBytes(40)); const challenge = b64(crypto.createHash('sha256').update(verifier).digest());
const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: 'http://localhost:6274/oauth/callback', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: env.MCP_PUBLIC_ORIGIN + '/api/mcp' });
r = await fetch(BASE + '/api/mcp/oauth/authorize?' + q, { redirect: 'manual' });
out('authorize', r.status + ' ' + (r.headers.get('location') || '').slice(0, 60));
r = await fetch(BASE + '/api/mcp/oauth/approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: q.toString() }) });
out('approve no session', r.status);
r = await fetch(BASE + '/api/mcp/oauth/approve', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.NEXT_PUBLIC_SUPABASE_ANON_KEY }, body: JSON.stringify({ query: q.toString() }) });
out('approve anon key', r.status);

// Simulate the owner's approval (what /api/mcp/oauth/approve would sign).
const code = sign('code', { cid: client.client_id, ru: 'http://localhost:6274/oauth/callback', cc: challenge, sub: env.MCP_OWNER_USER_ID, jti: b64(crypto.randomBytes(16)), exp: Math.floor(Date.now()/1000) + 300 });
const tok = (form) => fetch(BASE + '/api/mcp/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) }).then(async (x) => ({ s: x.status, j: await x.json() }));
let t = await tok({ grant_type: 'authorization_code', code, code_verifier: b64(crypto.randomBytes(40)), client_id: client.client_id, redirect_uri: 'http://localhost:6274/oauth/callback' });
out('token bad verifier', t.s + ' ' + t.j.error);
t = await tok({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: 'http://localhost:6274/oauth/callback' });
out('token ok', t.s + ' ' + Object.keys(t.j).join(','));
const t2 = await tok({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id });
out('code replay', t2.s + ' ' + t2.j.error);
const rf = await tok({ grant_type: 'refresh_token', refresh_token: t.j.refresh_token, client_id: client.client_id });
out('refresh', rf.s);
const rf2 = await tok({ grant_type: 'refresh_token', refresh_token: t.j.refresh_token, client_id: client.client_id });
out('refresh replay', rf2.s + ' ' + rf2.j.error);
const otherSub = sign('access', { sub: 'someone-else', ver: 1, aud: env.MCP_PUBLIC_ORIGIN + '/api/mcp', exp: Math.floor(Date.now()/1000)+600 });
r = await fetch(BASE + '/api/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + otherSub, 'content-type': 'application/json' }, body: '{}' });
out('other user token', r.status);

const access = rf.j.access_token;
let id = 0;
const rpc = async (method, params) => {
  const res = await fetch(BASE + '/api/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + access, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
  const txt = await res.text();
  const m = txt.match(/^data: (.*)$/m); return { status: res.status, body: m ? JSON.parse(m[1]) : (txt ? JSON.parse(txt) : null) };
};
const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
out('initialize', init.status + ' ' + init.body?.result?.protocolVersion + ' ' + init.body?.result?.serverInfo?.name);
const list = await rpc('tools/list', {});
out('tools', list.body?.result?.tools?.map((x) => x.name + (x.annotations?.readOnlyHint ? '(ro)' : '')).join(' '));
const calls = JSON.parse(process.argv[4] || '[]');
for (const [name, args] of calls) {
  const c = await rpc('tools/call', { name, arguments: args });
  console.log(`\n=== ${name} ${JSON.stringify(args)}${c.body?.result?.isError ? ' [isError]' : ''}\n` + (c.body?.result?.content?.[0]?.text ?? JSON.stringify(c.body)));
}
