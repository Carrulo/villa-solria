// Reads Booking reservation emails from carrulo@msn.com (Graph, Mail.Read
// only) and records what they say in channel_reservations. Never touches the
// mailbox and never stores email bodies. Run every 10 min by LaunchAgent
// com.villasolria.mail. Reconciling into bookings happens on Vercel
// (/api/cron/channel-reconcile).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const dir = path.dirname(fileURLToPath(import.meta.url));
for (const line of fs.readFileSync(path.join(dir, ".env"), "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const CLIENT_ID = "8a49b946-f3c5-4c6e-9fe9-42f01f9ad380";
const SCOPE = "https://graph.microsoft.com/Mail.Read offline_access";
const TOKEN_FILE = path.join(dir, "ms-token.json");
const STATE_FILE = path.join(dir, "mail-state.json");
const BACKFILL_FROM = "2026-04-01T00:00:00Z";
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function accessToken() {
  const saved = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
  const r = await fetch("https://login.microsoftonline.com/consumers/oauth2/v2.0/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: saved.refresh_token, scope: SCOPE }),
  }).then((x) => x.json());
  if (!r.access_token) throw new Error(`token: ${r.error} ${r.error_description || ""}`.slice(0, 300));
  if (r.refresh_token && r.refresh_token !== saved.refresh_token) {
    fs.writeFileSync(TOKEN_FILE, JSON.stringify({ ...saved, refresh_token: r.refresh_token, at: new Date().toISOString() }), { mode: 0o600 });
  }
  return r.access_token;
}

async function graph(token, url, text = false) {
  const headers = { Authorization: `Bearer ${token}` };
  if (text) headers.Prefer = 'outlook.body-content-type="text"';
  const r = await fetch(url.startsWith("http") ? url : `https://graph.microsoft.com/v1.0${url}`, { headers });
  if (!r.ok) throw new Error(`graph ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

const MONTHS = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
function ptDate(s) {
  const m = (s || "").match(/(\d{1,2}) de ([a-zç]+)\.? de (\d{4})/i);
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase().slice(0, 3)];
  if (!mon) return null;
  return `${m[3]}-${String(mon).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

// Booking signs its mail; a spoofed From fails DMARC. Only trust what passes.
async function authentic(token, id, domain) {
  const m = await graph(token, `/me/messages/${id}?$select=internetMessageHeaders`);
  const ar = (m.internetMessageHeaders || [])
    .filter((h) => /^authentication-results$/i.test(h.name))
    .map((h) => h.value.toLowerCase())
    .join(" ");
  return ar.includes("dmarc=pass") && ar.includes(domain);
}

const BOOKING_SUBJECT = /^Booking\.com - (.+?) \((\d{6,12}), [^,]+, (\d{1,2} de [a-zç]+ de \d{4})\)/i;

async function main() {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 15000 });
  await db.connect();
  const alerts = [];
  const counts = { seen: 0, booking: 0, guest: 0, skipped: 0 };
  try {
    const token = await accessToken();
    const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : { since: BACKFILL_FROM };
    let url = `/me/messages?$filter=receivedDateTime ge ${state.since}&$orderby=receivedDateTime asc&$top=100&$select=id,subject,from,receivedDateTime`;
    let last = state.since;
    while (url) {
      const page = await graph(token, url);
      for (const msg of page.value || []) {
        counts.seen++;
        last = msg.receivedDateTime;
        const from = (msg.from?.emailAddress?.address || "").toLowerCase();
        const subject = msg.subject || "";

        if (from === "noreply@booking.com" && subject.startsWith("Booking.com - ")) {
          const m = subject.match(BOOKING_SUBJECT);
          if (!m) continue; // sign-in alerts, invoices, password mails
          const kind = /cancelad/i.test(m[1]) ? "cancelled" : /nova reserva/i.test(m[1]) ? "confirmed" : null;
          if (!kind) { alerts.push(`Email do Booking que não sei ler: "${subject}"`); continue; }
          if (!(await authentic(token, msg.id, "booking.com"))) { counts.skipped++; alerts.push(`Email "Booking" sem DMARC válido, ignorado: "${subject}"`); continue; }
          const checkin = ptDate(m[3]);
          if (!checkin) { alerts.push(`Data ilegível: "${subject}"`); continue; }
          await db.query(
            `insert into channel_reservations (source, channel_ref, checkin, status, last_subject, updated_at)
             values ('booking', $1, $2, $3, $4, $5)
             on conflict (source, channel_ref) do update
               set checkin = excluded.checkin, status = excluded.status,
                   last_subject = excluded.last_subject, updated_at = excluded.updated_at
             where channel_reservations.updated_at <= excluded.updated_at`,
            [m[2], checkin, kind, subject.slice(0, 200), msg.receivedDateTime]
          );
          counts.booking++;
          continue;
        }

        const g = from.match(/^(\d{6,12})-[^@]*@guest\.booking\.com$/);
        if (g) {
          if (!(await authentic(token, msg.id, "booking.com"))) { counts.skipped++; continue; }
          const full = await graph(token, `/me/messages/${msg.id}?$select=body`, true);
          const body = (full.body?.content || "").replace(/\r/g, "");
          const field = (label) => {
            const m = body.match(new RegExp(label + "\\s*:?\\s*\\n?\\s*([^\\n]+)", "i"));
            return m ? m[1].trim() : null;
          };
          const name = field("Nome do hóspede:");
          const checkin = ptDate(field("Check-in:"));
          const checkout = ptDate(field("Check-out:"));
          const guests = parseInt(field("Total de hóspedes:") || "", 10);
          if (!checkin) continue;
          await db.query(
            `insert into channel_reservations (source, channel_ref, checkin, checkout, guest_name, num_guests, updated_at)
             values ('booking', $1, $2, $3, $4, $5, now())
             on conflict (source, channel_ref) do update
               set checkout = coalesce(excluded.checkout, channel_reservations.checkout),
                   guest_name = coalesce(excluded.guest_name, channel_reservations.guest_name),
                   num_guests = coalesce(excluded.num_guests, channel_reservations.num_guests)`,
            [g[1], checkin, checkout, name, Number.isFinite(guests) ? guests : null]
          );
          counts.guest++;
        }
      }
      url = page["@odata.nextLink"] || null;
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify({ since: last }));
  } catch (e) {
    alerts.push(`Leitor de emails falhou: ${String(e.message || e).slice(0, 200)}`);
  }
  const ok = !alerts.some((a) => a.startsWith("Leitor de emails falhou"));
  await db.query(
    `insert into service_heartbeats (name, beat_at, detail) values ('mail-reader', now(), $1)
     on conflict (name) do update set ${ok ? "beat_at = now()," : ""} detail = excluded.detail`,
    [JSON.stringify({ ...counts, alerts })]
  );
  if (alerts.length && process.env.OWNER_WHATSAPP) {
    await db.query(`insert into whatsapp_outbox (to_phone, body) values ($1, $2)`,
      [process.env.OWNER_WHATSAPP, "⚠️ Villa Solria — emails das plataformas\n\n" + alerts.join("\n")]);
  }
  log(JSON.stringify(counts), alerts.length ? alerts : "");
  await db.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
