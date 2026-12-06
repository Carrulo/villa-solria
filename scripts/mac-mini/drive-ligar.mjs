// Villa Solria WhatsApp — autorizar UMA vez a leitura da Drive de bruno@kontrolsat.com (OS ticket #35; cópia do do WhatsApp pessoal, token próprio desta pasta).
// Corre no Mac mini: abre um servidor só em 127.0.0.1 numa porta ao acaso, escreve no stdout o link de consentimento
// do Google; o Bruno abre-o no Chrome DESTE Mac mini e aceita; o Google volta a 127.0.0.1 com o código, que se troca
// pelo refresh token (gravado em .drive-token.json, 600). Recusa qualquer conta que não seja bruno@kontrolsat.com.
// Para revogar: myaccount.google.com/permissions → «Tracking sGTM» / cliente «Mac mini Bruno - Drive leitura», e apagar .drive-token.json.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliente, SCOPE, CONTA } from './drive.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const c = cliente(dir);
const b64 = (b) => Buffer.from(b).toString('base64url');
const verifier = b64(crypto.randomBytes(48));
const estado = b64(crypto.randomBytes(16));

const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname !== '/') { res.writeHead(404); return res.end(); }
  const fim = (msg, ok = false) => { res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(msg); console.log(msg); srv.close(); setTimeout(() => process.exit(ok ? 0 : 1), 200); };
  if (u.searchParams.get('state') !== estado) return fim('Estado diferente; nada gravado.');
  if (u.searchParams.get('error')) return fim(`Recusado no Google (${u.searchParams.get('error')}); nada gravado.`);
  try {
    const redirect_uri = `http://127.0.0.1:${srv.address().port}/`;
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: u.searchParams.get('code') || '', client_id: c.client_id, client_secret: c.client_secret, redirect_uri, grant_type: 'authorization_code', code_verifier: verifier }),
    });
    const j = await r.json();
    if (!j.refresh_token) return fim(`O Google não devolveu refresh token (${j.error || 'sem motivo'}); nada gravado.`);
    const quem = await (await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers: { Authorization: `Bearer ${j.access_token}` } })).json();
    const email = String(quem?.user?.emailAddress || '').toLowerCase();
    if (email !== CONTA) {
      await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(j.refresh_token), { method: 'POST' }).catch(() => {});
      return fim(`Conta errada (${email || '?'}): só aceito ${CONTA}. Acesso revogado, nada gravado.`);
    }
    fs.writeFileSync(path.join(dir, '.drive-token.json'), JSON.stringify({ refresh_token: j.refresh_token, conta: email, quando: new Date().toISOString() }), { mode: 0o600 });
    fs.chmodSync(path.join(dir, '.drive-token.json'), 0o600);
    fim(`Drive de ${email} ligada a este Mac mini (só leitura). Podes fechar esta janela.`, true);
  } catch (e) { fim(`Erro: ${e.message}; nada gravado.`); }
});

srv.listen(0, '127.0.0.1', () => {
  const p = new URLSearchParams({
    client_id: c.client_id, redirect_uri: `http://127.0.0.1:${srv.address().port}/`, response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent', login_hint: CONTA, state: estado,
    code_challenge: b64(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
  });
  console.log(`https://accounts.google.com/o/oauth2/v2/auth?${p}`);
});
setTimeout(() => { console.log('Expirou (10 min) sem autorização; nada gravado.'); process.exit(1); }, 10 * 60_000);
