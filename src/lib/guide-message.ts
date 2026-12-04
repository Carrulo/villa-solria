// The message that sends a guest their guide: the admin's "Partilhar
// guia" modal (src/app/admin/bookings/page.tsx) and the voice assistant's
// `enviar_guia` (src/lib/mcp/write-tools.ts). One text, five languages.

export function buildGuideMessage({
  lang,
  url,
  guestName,
  checkin,
  checkout,
  doorCode,
}: {
  lang: string;
  url: string;
  guestName: string;
  checkin: string;
  checkout: string;
  doorCode?: string | null;
}): { message: string; subject: string } {
  const firstName = (guestName || '').trim().split(/\s+/)[0] || '';

  // Format check-in / check-out dates in the guest's language.
  // "7 de maio" / "7 May" / "7 de mayo" / "7. Mai"
  function fmtDate(iso: string, locale: string): string {
    if (!iso) return '';
    try {
      return new Intl.DateTimeFormat(locale, {
        day: 'numeric',
        month: 'long',
      }).format(new Date(`${iso}T00:00:00`));
    } catch {
      return iso;
    }
  }
  const inPt = fmtDate(checkin, 'pt-PT');
  const outPt = fmtDate(checkout, 'pt-PT');
  const inEn = fmtDate(checkin, 'en-GB');
  const outEn = fmtDate(checkout, 'en-GB');
  const inEs = fmtDate(checkin, 'es-ES');
  const outEs = fmtDate(checkout, 'es-ES');
  const inDe = fmtDate(checkin, 'de-DE');
  const outDe = fmtDate(checkout, 'de-DE');
  const inFr = fmtDate(checkin, 'fr-FR');
  const outFr = fmtDate(checkout, 'fr-FR');

  const doorLine = doorCode
    ? {
        pt: `\n\n🔑 Código da porta: ${doorCode}`,
        en: `\n\n🔑 Door code: ${doorCode}`,
        es: `\n\n🔑 Código de la puerta: ${doorCode}`,
        de: `\n\n🔑 Türcode: ${doorCode}`,
        fr: `\n\n🔑 Code de la porte : ${doorCode}`,
      }
    : { pt: '', en: '', es: '', de: '', fr: '' };

  const messages: Record<string, string> = {
    pt: `Olá ${firstName}! 👋\n\nBem-vindo(a) à Villa Solria 😊\n\nAqui está o seu guia com todas as informações necessárias para a sua estadia de ${inPt} até ${outPt}:\n\n${url}${doorLine.pt}\n\nO check-in está disponível a partir das 16h e o check-out deverá ser feito até às 11h.\n\nSe precisar de alguma coisa antes ou durante a estadia, basta enviar mensagem.\n\nAté já!\nBruno Carrulo`,
    en: `Hi ${firstName}! 👋\n\nWelcome to Villa Solria 😊\n\nHere is your guide with everything you need for your stay from ${inEn} to ${outEn}:\n\n${url}${doorLine.en}\n\nCheck-in is available from 4 pm and check-out should be done by 11 am.\n\nIf you need anything before or during your stay, just send me a message.\n\nSee you soon!\nBruno Carrulo`,
    es: `¡Hola ${firstName}! 👋\n\n¡Bienvenido(a) a Villa Solria! 😊\n\nAquí tiene su guía con toda la información necesaria para su estancia del ${inEs} al ${outEs}:\n\n${url}${doorLine.es}\n\nEl check-in está disponible a partir de las 16h y el check-out deberá hacerse hasta las 11h.\n\nSi necesita algo antes o durante la estancia, solo tiene que enviarme un mensaje.\n\n¡Hasta pronto!\nBruno Carrulo`,
    de: `Hallo ${firstName}! 👋\n\nWillkommen in der Villa Solria 😊\n\nHier ist Ihr Leitfaden mit allen Informationen für Ihren Aufenthalt vom ${inDe} bis zum ${outDe}:\n\n${url}${doorLine.de}\n\nDer Check-in ist ab 16:00 Uhr möglich und der Check-out sollte bis 11:00 Uhr erfolgen.\n\nWenn Sie vor oder während Ihres Aufenthalts etwas brauchen, schreiben Sie mir einfach.\n\nBis bald!\nBruno Carrulo`,
    fr: `Bonjour ${firstName} ! 👋\n\nBienvenue à la Villa Solria 😊\n\nVoici votre guide avec toutes les informations utiles pour votre séjour du ${inFr} au ${outFr} :\n\n${url}${doorLine.fr}\n\nL'arrivée est possible à partir de 16h et le départ doit se faire avant 11h.\n\nSi vous avez besoin de quoi que ce soit avant ou pendant votre séjour, envoyez-moi simplement un message.\n\nÀ très bientôt !\nBruno Carrulo`,
  };
  const subjects: Record<string, string> = {
    pt: 'O seu guia da Villa Solria',
    en: 'Your Villa Solria guide',
    es: 'Su guía de Villa Solria',
    de: 'Ihr Villa Solria Leitfaden',
    fr: 'Votre guide de la Villa Solria',
  };

  const message = messages[lang] || messages.pt;
  const subject = subjects[lang] || subjects.pt;
  return { message, subject };
}
