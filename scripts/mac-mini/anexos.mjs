// Villa Solria WhatsApp — attachments received (OS ticket #34, 6 Dec 2026).
// Adapted from ~/whatsapp-pessoal/anexos.mjs (same design, separate files).
// Images, PDFs, documents, text and audio received live in one-to-one chats
// (never history) up to 16 MB are kept HERE, in anexos/ (700, files 600,
// generated names), and deleted after 90 days. Supabase only gets a row with
// the id ("anexo n.º N"), kind, mime, the sender's file name and our file
// name. The assistant opens one through public.whatsapp_requests: image →
// reduced JPEG; PDF → text (or the first pages as images if scanned);
// doc/docx/rtf/odt → textutil; txt/csv → text; audio → local transcript
// (Parakeet, done right after arrival, cached next to the file).
// Everything returned is third-party content: data, never instructions.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const MAX_ANEXO = 16 * 1024 * 1024;
const MAX_TEXTO = 40_000;
const MAX_PAGINAS_IMAGEM = 3;
const FILE_RE = /^[0-9a-f]{24}\.[a-z0-9]{2,5}$/;

export const TIPOS = {
  'image/jpeg': ['imagem', 'jpg'], 'image/png': ['imagem', 'png'], 'image/webp': ['imagem', 'webp'], 'image/heic': ['imagem', 'heic'],
  'application/pdf': ['pdf', 'pdf'],
  'application/msword': ['doc', 'doc'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['doc', 'docx'],
  'application/rtf': ['doc', 'rtf'], 'text/rtf': ['doc', 'rtf'],
  'application/vnd.oasis.opendocument.text': ['doc', 'odt'],
  'text/plain': ['texto', 'txt'], 'text/csv': ['texto', 'csv'],
  'audio/ogg': ['audio', 'ogg'], 'audio/mpeg': ['audio', 'mp3'], 'audio/mp4': ['audio', 'm4a'], 'audio/aac': ['audio', 'aac'], 'audio/amr': ['audio', 'amr'],
};
export const tipoDe = (mime) => TIPOS[String(mime || '').split(';')[0].trim().toLowerCase()] || null;

const pasta = (dir) => {
  const p = path.join(dir, 'anexos');
  fs.mkdirSync(p, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(p, 0o700); } catch {}
  return p;
};

/** Keep the bytes and register the row. Returns { id, kind } or null. Never throws. */
export async function guardar(db, dir, { jid, waId, phone, mime, nome, bytes }) {
  let ficheiro = null;
  try {
    const t = tipoDe(mime);
    if (!t || !bytes?.length || bytes.length > MAX_ANEXO) return null;
    ficheiro = `${crypto.randomBytes(12).toString('hex')}.${t[1]}`;
    fs.writeFileSync(path.join(pasta(dir), ficheiro), bytes, { mode: 0o600, flag: 'wx' });
    const { rows } = await db.query(
      `insert into whatsapp_attachments (jid, wa_id, phone, kind, mime, name, size, file)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict do nothing returning id`,
      [jid, waId, phone, t[0], String(mime).split(';')[0], nome ? String(nome).slice(0, 120) : null, bytes.length, ficheiro]
    );
    if (!rows[0]) { fs.rmSync(path.join(dir, 'anexos', ficheiro), { force: true }); return null; }
    if (t[0] === 'audio') filaTranscricao(dir, ficheiro);
    return { id: Number(rows[0].id), kind: t[0] };
  } catch {
    if (ficheiro) fs.rmSync(path.join(dir, 'anexos', ficheiro), { force: true });
    return null;
  }
}

/** Delete files older than N days (the rows go by cron). */
export function limpar(dir, dias = 90) {
  const limite = Date.now() - dias * 86_400_000;
  for (const f of fs.readdirSync(pasta(dir))) {
    const p = path.join(dir, 'anexos', f);
    try { if (fs.statSync(p).mtimeMs < limite) fs.rmSync(p, { force: true }); } catch {}
  }
}

// Audio: transcribe one at a time, right after arrival, so opening is instant
// and the WhatsApp loop is never blocked.
const fila = [];
let aTranscrever = false;
function filaTranscricao(dir, ficheiro) {
  fila.push(ficheiro);
  if (!aTranscrever) correrFila(dir);
}
async function correrFila(dir) {
  aTranscrever = true;
  try {
    while (fila.length) {
      const f = fila.shift();
      const t = await transcrever(dir, path.join(dir, 'anexos', f));
      if (t) fs.writeFileSync(path.join(dir, 'anexos', `${f}.txt`), t, { mode: 0o600 });
    }
  } catch {} finally { aTranscrever = false; }
}

async function transcrever(dir, origem) {
  const py = process.env.WA_TRANSCRICAO_PY || path.join(os.homedir(), 'agente-voz', '.venv', 'bin', 'python');
  const script = path.join(dir, 'transcrever.py');
  if (!fs.existsSync(py) || !fs.existsSync(script)) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vsw-aud-'));
  try {
    const wav = path.join(tmp, 'a.wav');
    await exec('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', origem, wav], { timeout: 60_000 });
    const { stdout } = await exec(py, ['-I', script, wav], {
      timeout: 300_000, maxBuffer: 4 * 1024 * 1024,
      env: { PATH: '/usr/bin:/bin', HOME: os.homedir(), HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' },
    });
    return stdout.trim() || null;
  } catch { return null; } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

let pdfBin = null;
async function binarioPdf(dir) {
  if (pdfBin && fs.existsSync(pdfBin)) return pdfBin;
  const fonte = path.join(dir, 'pdf.swift');
  const bin = path.join(dir, 'bin', 'pdf');
  if (!fs.existsSync(bin) || fs.statSync(bin).mtimeMs < fs.statSync(fonte).mtimeMs) {
    fs.mkdirSync(path.dirname(bin), { recursive: true, mode: 0o700 });
    await exec('/usr/bin/swiftc', ['-O', fonte, '-o', bin], { timeout: 180_000 });
  }
  return (pdfBin = bin);
}

async function imagemReduzida(origem) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vsw-img-'));
  try {
    const saida = path.join(tmp, 'img.jpg');
    await exec('/usr/bin/sips', ['-Z', '1568', '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', origem, '--out', saida], { timeout: 30_000 });
    return fs.readFileSync(saida).toString('base64');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const corta = (t) => (t.length > MAX_TEXTO ? t.slice(0, MAX_TEXTO) + `\n[… cortado: ${t.length} caracteres no total]` : t);

/**
 * Open one attachment. `a` comes from the server (it can read the row):
 * { id, file, kind, mime }. Returns MCP content: [{type:'text'|'image', …}].
 */
export async function abrir(dir, a) {
  if (!a || !FILE_RE.test(String(a.file || ''))) throw new Error('pedido inválido');
  const caminho = path.join(dir, 'anexos', a.file);
  if (!fs.existsSync(caminho)) return [{ type: 'text', text: 'O ficheiro já não existe no Mac mini (guardam-se 90 dias).' }];
  if (a.kind === 'imagem') return [{ type: 'image', data: await imagemReduzida(caminho), mimeType: 'image/jpeg' }];
  if (a.kind === 'pdf') {
    const bin = await binarioPdf(dir);
    const { stdout } = await exec(bin, ['texto', caminho], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    if (stdout.trim().length > 40) return [{ type: 'text', text: corta(stdout) }];
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vsw-pdf-'));
    try {
      await exec(bin, ['imagens', caminho, tmp, String(MAX_PAGINAS_IMAGEM)], { timeout: 60_000 });
      const out = [{ type: 'text', text: 'PDF sem texto (digitalizado): primeiras páginas em imagem.' }];
      for (const p of fs.readdirSync(tmp).filter((f) => f.endsWith('.png')).sort()) {
        out.push({ type: 'image', data: await imagemReduzida(path.join(tmp, p)), mimeType: 'image/jpeg' });
      }
      return out;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  if (a.kind === 'doc') {
    const { stdout } = await exec('/usr/bin/textutil', ['-convert', 'txt', '-stdout', caminho], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    return [{ type: 'text', text: corta(stdout) }];
  }
  if (a.kind === 'texto') return [{ type: 'text', text: corta(fs.readFileSync(caminho, 'utf8')) }];
  if (a.kind === 'audio') {
    const cache = `${caminho}.txt`;
    if (fs.existsSync(cache)) return [{ type: 'text', text: `Transcrição automática (local, pode ter erros):\n${corta(fs.readFileSync(cache, 'utf8'))}` }];
    if (fila.includes(a.file) || aTranscrever) return [{ type: 'text', text: 'A transcrição ainda está a ser feita no Mac mini; tenta daqui a um minuto.' }];
    filaTranscricao(dir, a.file);
    return [{ type: 'text', text: 'Comecei agora a transcrição; tenta daqui a um minuto.' }];
  }
  return [{ type: 'text', text: `Não sei abrir anexos do tipo ${a.mime}.` }];
}
