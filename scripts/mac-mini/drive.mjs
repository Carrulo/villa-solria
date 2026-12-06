// Villa Solria WhatsApp — ficheiros da Google Drive (bruno@kontrolsat.com) para anexar a mensagens (OS ticket #35).
// Cópia do drive.mjs do WhatsApp pessoal, com token PRÓPRIO nesta pasta (~/villa-solria-whatsapp/.drive-token.json).
// Acesso próprio do Mac mini, SÓ DE LEITURA (drive.readonly), separado do do correio (mail-mcp) e revogável à parte:
//   cliente OAuth «Mac mini Bruno - Drive leitura» (App para computador) em .drive-cliente.json (600)
//   refresh token em .drive-token.json (600), criado uma vez com `node drive-ligar.mjs` (redireção para 127.0.0.1).
// Os bytes vão da Drive para o WhatsApp dentro do Mac mini: nunca passam pelo agente.
// ⚠️ Isto é «ler um ficheiro da empresa e mandá-lo para fora». Por isso só entra no envio em 2 passos: o passo 1
// mostra nome, tamanho e destinatário, o código fica ligado ao id + checksum, e o serviço volta a confirmar antes de enviar.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.env.WA_VILLA_DIR || path.dirname(fileURLToPath(import.meta.url));
export const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const CONTA = 'bruno@kontrolsat.com';
export const MAX_DRIVE = 25 * 1024 * 1024;
const API = 'https://www.googleapis.com/drive/v3';

/** Tipos que se podem enviar. Documentos nativos do Google (Docs/Sheets) não: exportar para PDF na Drive. */
export const TIPOS_DRIVE = new Set([
  'application/pdf', 'image/jpeg', 'image/png', 'image/webp',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain', 'text/csv',
]);

export class DriveErro extends Error {}

export function cliente(d = dir) {
  const f = path.join(d, '.drive-cliente.json');
  if (!fs.existsSync(f)) throw new DriveErro('A Drive não está ligada a este Mac mini (falta o cliente OAuth).');
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  const c = j.installed || j.web || {};
  if (!c.client_id || !c.client_secret) throw new DriveErro('Cliente OAuth da Drive incompleto.');
  return c;
}

let cache = { token: '', expira: 0 };
async function acesso(d = dir) {
  if (cache.token && cache.expira > Date.now() + 30_000) return cache.token;
  const f = path.join(d, '.drive-token.json');
  if (!fs.existsSync(f)) throw new DriveErro('A Drive ainda não foi autorizada neste Mac mini (correr drive-ligar.mjs).');
  const { refresh_token } = JSON.parse(fs.readFileSync(f, 'utf8'));
  const c = cliente(d);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, refresh_token, grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new DriveErro(`A Drive recusou o acesso (${j.error || r.status}). Pode ter sido revogado: volta a correr drive-ligar.mjs.`);
  cache = { token: j.access_token, expira: Date.now() + (Number(j.expires_in) || 3000) * 1000 };
  return cache.token;
}

async function pedir(caminho, params = {}, bruto = false) {
  const u = new URL(API + caminho);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { Authorization: `Bearer ${await acesso()}` }, signal: AbortSignal.timeout(bruto ? 120_000 : 20_000) });
  if (r.status === 404) throw new DriveErro('Ficheiro não encontrado na Drive.');
  if (!r.ok) throw new DriveErro(`A Drive respondeu ${r.status}.`);
  return bruto ? Buffer.from(await r.arrayBuffer()) : r.json();
}

const CAMPOS = 'id,name,mimeType,size,md5Checksum,modifiedTime';
const parecId = (t) => t.length > 24 && !/[\s.]/.test(t);

export async function meta(id) {
  return pedir('/files/' + encodeURIComponent(id), { fields: CAMPOS, supportsAllDrives: 'true' });
}

/** Valida um ficheiro para envio. Devolve a meta ou lança DriveErro com a razão. */
export function validar(m) {
  if (!m?.id) throw new DriveErro('Ficheiro inválido.');
  if (String(m.mimeType || '').startsWith('application/vnd.google-apps')) {
    throw new DriveErro(`«${m.name}» é um documento do Google, não um ficheiro. Exporta-o para PDF na Drive e anexa esse.`);
  }
  if (!TIPOS_DRIVE.has(m.mimeType)) throw new DriveErro(`«${m.name}» é do tipo ${m.mimeType}, que não envio pelo WhatsApp.`);
  const t = Number(m.size || 0);
  if (!t) throw new DriveErro(`«${m.name}» está vazio.`);
  if (t > MAX_DRIVE) throw new DriveErro(`«${m.name}» tem ${(t / 1048576).toFixed(1)} MB (máx. ${MAX_DRIVE / 1048576} MB).`);
  if (!m.md5Checksum) throw new DriveErro(`A Drive não deu o checksum de «${m.name}»; não o envio.`);
  return m;
}

/** Encontra UM ficheiro por id ou por nome. Ambíguo → DriveErro com a lista curta. */
export async function resolver(consulta) {
  const q = String(consulta || '').trim();
  if (!q) throw new DriveErro('Diz o nome ou o id do ficheiro da Drive.');
  if (parecId(q)) return validar(await meta(q));
  const seguro = q.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const d = await pedir('/files', {
    q: `name contains '${seguro}' and trashed = false and mimeType != 'application/vnd.google-apps.folder'`,
    pageSize: '10', orderBy: 'modifiedTime desc', fields: `files(${CAMPOS})`,
    supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
  });
  const fs_ = d.files || [];
  if (!fs_.length) throw new DriveErro(`Não encontrei nenhum ficheiro com «${q}» no nome.`);
  const exato = fs_.filter((f) => f.name.toLowerCase() === q.toLowerCase());
  const escolha = exato.length === 1 ? exato : fs_;
  if (escolha.length > 1) {
    throw new DriveErro(`«${q}» corresponde a ${fs_.length}${fs_.length === 10 ? '+' : ''} ficheiros: ` +
      fs_.slice(0, 8).map((f) => `«${f.name}» (id ${f.id}, ${(Number(f.size || 0) / 1024).toFixed(0)} KB)`).join('; ') + '. Diz qual (o id resolve).');
  }
  return validar(escolha[0]);
}

/** Descarrega os bytes. Confere tamanho e md5 com os que foram mostrados ao Bruno. */
export async function descarregar(id, { tamanho, md5 }) {
  const m = validar(await meta(id));
  if (Number(m.size) !== Number(tamanho) || m.md5Checksum !== md5) throw new DriveErro('o ficheiro mudou na Drive desde a proposta');
  const bytes = await pedir('/files/' + encodeURIComponent(id), { alt: 'media', supportsAllDrives: 'true' }, true);
  const { createHash } = await import('node:crypto');
  if (bytes.length !== Number(tamanho) || createHash('md5').update(bytes).digest('hex') !== md5) throw new DriveErro('o ficheiro descarregado não confere com o proposto');
  return { bytes, nome: m.name, mime: m.mimeType };
}
