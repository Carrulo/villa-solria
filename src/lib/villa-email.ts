// A plain email from the Villa (ticket #2, 29 Nov): the voice assistant's
// `enviar_email`. Same Resend account and the same sender as the booking
// confirmations (settings.resend_api_key / email_from_address, see
// src/lib/email.ts) — villasolria.com is verified there with DKIM
// (resend._domainkey) and SPF on send.villasolria.com, DMARC p=none —
// so it lands like the confirmations do.
//
// Replies go to the sender address (reservas@villasolria.com), which
// Cloudflare Email Routing already forwards to Bruno; a blind copy goes to
// settings.notify_owner_email so the conversation is in his own mailbox.
// The personal address is never shown to the recipient.

import { Resend } from 'resend';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface VillaEmail {
  to: string;
  subject: string;
  text: string;
  /** Message-ID of the email being answered, to stay in the same thread. */
  inReplyTo?: string;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export async function villaEmailSettings(supabase: SupabaseClient) {
  const { data } = await supabase
    .from('settings')
    .select('key, value')
    .in('key', ['resend_api_key', 'email_from_address', 'notify_owner_email']);
  const s: Record<string, string> = {};
  for (const r of data || []) s[r.key] = typeof r.value === 'string' ? r.value : String(r.value ?? '');
  const from = s.email_from_address || 'Villa Solria <reservas@villasolria.com>';
  return {
    apiKey: s.resend_api_key || '',
    from,
    replyTo: (from.match(/<([^>]+)>/)?.[1] || from).trim(),
    ownerCopy: (s.notify_owner_email || '').trim(),
  };
}

export async function sendVillaEmail(
  supabase: SupabaseClient,
  email: VillaEmail
): Promise<{ ok: true; id: string | null } | { ok: false; error: string }> {
  const cfg = await villaEmailSettings(supabase);
  if (!cfg.apiKey) return { ok: false, error: 'Resend não configurado' };

  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.55;color:#1f2937;">${escapeHtml(
    email.text
  ).replace(/\n/g, '<br>')}</body></html>`;

  const headers: Record<string, string> = {};
  if (email.inReplyTo) {
    const id = email.inReplyTo.trim().replace(/^<?/, '<').replace(/>?$/, '>');
    headers['In-Reply-To'] = id;
    headers['References'] = id;
  }

  try {
    const resend = new Resend(cfg.apiKey);
    // Resend reports API failures in the return value, not by throwing.
    const { data, error } = await resend.emails.send({
      from: cfg.from,
      to: email.to,
      replyTo: cfg.replyTo,
      bcc: cfg.ownerCopy && cfg.ownerCopy.toLowerCase() !== email.to.toLowerCase() ? cfg.ownerCopy : undefined,
      subject: email.subject,
      text: email.text,
      html,
      headers: Object.keys(headers).length ? headers : undefined,
    });
    if (error) return { ok: false, error: error.message };
    return { ok: true, id: data?.id ?? null };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
