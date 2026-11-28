import { createServerClient } from './supabase-server';

/**
 * Queue a WhatsApp message. Nothing is sent from Vercel: a small service on
 * Bruno's Mac mini (~/villa-solria-whatsapp, a dedicated number linked over
 * the WhatsApp Web protocol) polls `whatsapp_outbox` every 10 s and delivers
 * it. Never throws — a missing WhatsApp must not fail the caller.
 */
export async function queueWhatsApp(phone: string, text: string): Promise<void> {
  const digits = (phone || '').replace(/\D/g, '');
  if (digits.length < 9) return;
  // Portuguese numbers are often stored without the country code.
  const toPhone = digits.length === 9 ? `351${digits}` : digits;
  try {
    const supabase = createServerClient();
    const { error } = await supabase.from('whatsapp_outbox').insert({ to_phone: toPhone, body: text });
    if (error) console.error('[whatsapp] queue failed:', error.message);
  } catch (err) {
    console.error('[whatsapp] queue failed:', err);
  }
}

/**
 * WhatsApp uses *bold* and _italic_ like Telegram's Markdown, so most
 * messages pass as they are; only Telegram's backslash escapes go.
 */
export function telegramToWhatsApp(text: string): string {
  return text.replace(/\\([_*`[\]])/g, '$1');
}
