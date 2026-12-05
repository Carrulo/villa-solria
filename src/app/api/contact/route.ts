import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import { createServerClient } from '@/lib/supabase-server';
import { sendTelegramNotification } from '@/lib/telegram';
import { villaEmailSettings } from '@/lib/villa-email';

// Site contact form (ticket #7). Until 5 Dec 2026 nothing survived: the
// insert named a column that doesn't exist (email_sent) and the email went
// from Resend's test sender, which only delivers to the account owner. Now:
// the message is kept in contact_messages (the assistant's `contactos`
// reads it, `enviar_email` answers and marks it replied), Bruno gets it
// whole by Telegram/WhatsApp and by email with Reply-To = the visitor.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const name = String(body.name || '').trim().slice(0, 200);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 200);
    const phone = String(body.phone || '').trim().slice(0, 50);
    const message = String(body.message || '').trim().slice(0, 5000);

    if (!name || !email || !message) {
      return NextResponse.json({ error: 'Name, email, and message are required' }, { status: 400 });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: 'Invalid email' }, { status: 400 });
    }

    const supabase = createServerClient();
    const { data: row, error: insertError } = await supabase
      .from('contact_messages')
      .insert({ name, email, phone: phone || null, message, status: 'new' })
      .select('id')
      .single();
    if (insertError) console.error('[contact] insert failed:', insertError.message);

    // Whole message to Bruno (Telegram also copies to his WhatsApp).
    const text = message.length > 3000 ? `${message.slice(0, 3000)}…` : message;
    await sendTelegramNotification(
      `📩 Nova mensagem de contacto${row ? ` (n.º ${row.id})` : ''}\n\n👤 ${name}\n📧 ${email}${phone ? `\n📞 ${phone}` : ''}\n\n${text}\n\nResponder: diz ao assistente "responde ao contacto ${row?.id ?? name}".`
    ).catch(() => {});

    try {
      const cfg = await villaEmailSettings(supabase);
      if (cfg.apiKey && cfg.ownerCopy) {
        const { error } = await new Resend(cfg.apiKey).emails.send({
          from: cfg.from,
          to: cfg.ownerCopy,
          replyTo: email,
          subject: `[Villa Solria] Contacto de ${name}`,
          text: `${name} <${email}>${phone ? `\nTel: ${phone}` : ''}\n\n${message}`,
          html: `<p><strong>${esc(name)}</strong> &lt;${esc(email)}&gt;${phone ? `<br>Tel: ${esc(phone)}` : ''}</p><p>${esc(message).replace(/\n/g, '<br>')}</p>`,
        });
        if (error) console.error('[contact] email failed:', error.message);
      }
    } catch (err) {
      console.error('[contact] email error:', err);
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('Contact API error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
