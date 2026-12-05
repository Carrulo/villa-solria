@AGENTS.md

# Villa Solria — Claude Instructions

## 📍 Current State (updated 2026-12-05 00:40)
- **TTLock ligada** (`a8afc9b`): `src/lib/ttlock.ts`, `GET /api/ttlock/status` (admin ou Bearer CRON_SECRET) → fechadura "Tavira Home" lockId 3141289, gateway ligado. Credenciais `TTLOCK_*` só na Vercel (Sensitive, não se lêem com `vercel env pull`); para regravar: `zsh scripts/ttlock-env.sh`. API EU `euapi.ttlock.com`, password em MD5. **Código automático ligado 5 Dez** (`/api/cron/door-codes`, pg_cron `door-codes` minuto 15, migração 040): 4 últimos dígitos do telefone, criado 7 dias antes (abertura do guia), 16h→11h Lisboa, apagado se cancelada (`bookings.ttlock_pwd_id`); substitui o `guide_door_code` geral que as reservas manuais copiam; código à mão fica; sem telefone na véspera ou prolongamento do mesmo hóspede → Telegram. `?dry=1` simula, `?selftest=1` cria+apaga um código em 2030. **Telefone**: só o email do VRBO o traz ("Telefone do viajante" → `channel_reservations.guest_phone`, migração 041, `mail.mjs` actualizado no Mac mini a 5 Dez, backup `mail.mjs.bak-20261205`); o cron cria a ficha da estadia VRBO só-iCal e o código. Airbnb/Booking: o Bruno cola o número da app — no admin, **"Partilhar guia" → Telefone → Guardar telefone** (grava e chama logo `/api/cron/door-codes`, que aceita sessão de admin), ou pelo assistente. Primeiro código real: Chen Zhang 8-9 Dez (8225, `ttlock_pwd_id` 140282380). Se o assistente de voz não vir campos novos de uma ferramenta, é cache do claude.ai: desligar/ligar o conector.
- **Ticket #5 (guia por ferramenta)**: em produção desde 4 Dez (`cfd414d`). `definir_codigo_porta` grava telefone + código + língua; `enviar_guia` com `lingua` e `via` villa|pessoal (pessoal = devolve texto + link `api.whatsapp.com`, o servidor da Villa não envia do WhatsApp pessoal). ⚠️ Celia Tena (6-8 Dez) tem código da porta `1234` na ficha — confirmar se é o real.
- **30 Nov — casa bloqueada à mão 30 Nov, 1 e 2 Dez** (`blocked_dates` manual) por estar por limpar depois do Yaroslav; desbloquear quando a Leonor limpar. Ticket #4: `bloquear_datas` foi recusado na chamada de voz (o pedido de permissão do claude.ai não se aceita em voz) → `ec1044a` tira `destructiveHint` a bloquear/desbloquear e manda o assistente avisar logo + ticket urgente; **falta deploy (push) e o Bruno pôr "Permitir sempre" nas ferramentas do conector**. Ticket #3 (urgente, aberto): às 00:20 a Leonor recebeu "já não há limpeza a 30 nov" com hóspede a sair — saída de reserva só-iCal mal calculada.
- **Emails do Booking → reservas: LIGADO a 28 Nov 23:10.** Nenhuma plataforma dá API a anfitriões. Mac mini `~/villa-solria-whatsapp/mail.mjs` (LaunchAgent `com.villasolria.mail`, de 10 em 10 min, cópia em `scripts/mac-mini/`) lê o carrulo@msn.com via Graph (token próprio `ms-token.json` chmod 600, device code com `mail-auth.mjs`; ⚠️ a app "mail-mcp carrulo" já tinha Mail.Send consentido, por isso o token também o traz — o código nunca envia) → só emails Booking com DMARC pass: "Nova reserva!/de última hora/Reserva cancelada! (ID, data)" e mensagens `*@guest.booking.com` (nome, datas, pessoas) → `channel_reservations` (032). `/api/cron/channel-reconcile` (pg_cron `5-59/10`, `?dry=1` para testar): separa blocos com entradas no meio (`src/lib/channel-split.ts`, testado em Dez → só 8 e 24), põe nomes nas criadas automaticamente ("Hóspede Booking …"), cancela só se o feed já não fechar as noites; cada alteração → Telegram. Leitura de Abr-Nov: 27 avisos + 39 mensagens, tudo bate com o extranet, dry-run vazio. Vigia `mail-reader-watchdog` (034): sem leitura há 40 min → Telegram. Uma regra do Outlook mete estes emails em "Viagens e Transportes". **Airbnb + VRBO ligados 28 Nov 23:15** (`ab44b1a`): Airbnb "Reserva confirmada - X chega em…" (corpo: código HM…, check-in/out sem ano → ano inferido, hóspedes) e "Cancelado: reserva HM… de … – …" (travessão Unicode); VRBO "Reserva Imediata de X: d/m - d/m/aaaa - Vrbo Portugal #12119985" (#12119985 = propriedade; nº da reserva HA-… no corpo; cancelamento VRBO ainda nunca visto → alerta). iCal destes canais já vem por reserva: o email só preenche nome/pessoas da tarefa do iCal e trata cancelamentos com a mesma regra. 1ª corrida real: Rita Siebold (VRBO, 2p) e António Maia (Booking, 5p).
- **Estadia longa Yaroslav Panfilenko / Veronika (29 Nov)** — WhatsApp +90 531 595 61 17. Booking 28-29 Nov (VS-M-2026-0029) + prolongamento 29-30 Nov (Booking, ainda só tarefa iCal "CLOSED", sem linha em `bookings`). Pediram preço mensal "até Maio". **Proposta enviada 29 Nov 10:08** (sim do Bruno): 1 800 €/mês = 60 €/noite, luz incluída até 100 €/mês (excesso ao custo), limpeza+roupa ao sábado opcional 70 €/semana (preço a acertar com a Leonor), 1.º mês + caução 1 000 € para bloquear, meses seguintes adiantados. Períodos livres enviados: 30 Nov-6 Dez · 9-22 Dez · **1 Jan-26 Mar** (84 n = 5 040 €) · 29 Mar-8 Abr · 11 Abr-6 Mai. **À espera da resposta.** Se aceitarem: reserva manual no admin (o site não tem link de pagamento para preço negociado; pagamento por transferência) e fechar as datas no Booking/Airbnb/VRBO só depois de o 1.º pagamento entrar.
- **⚠️ Por verificar 29 Nov**: depois de separar Dez, o feed do Booking **deixou de exportar 6-9 Dez e 22 Dez-1 Jan** (às 23:00 só exportava 28 Nov, Mar, Abr, Jul). Suspeita: eco — o nosso `villa-solria.ics` exporta **todas** as `bookings` confirmadas, incluindo as de origem Booking, e o Booking importa-as de volta. Noites continuam fechadas em todo o lado (site via `bookings`, Airbnb/VRBO via o nosso feed). Risco: se uma destas reservas for cancelada no Booking, a linha nossa mantém as noites fechadas nos 3 canais até alguém a cancelar.
- **Diagnóstico das 3 plataformas + site (28 Nov)** → [docs/diagnostico-2026-11-29.md](docs/diagnostico-2026-11-29.md). Resumo: Airbnb OK (host-only, "sem taxas adicionais", = Booking); **VRBO abaixo do site em todas as datas** (desconto "Reservas antecipadas" ~10% + limpeza 90 €) — corrigir só com sim do Bruno; Booking Genius 15% põe membros abaixo do site; fotos de topo do Booking são frigorífico/sanita; câmara exterior por declarar. `settings.booking_rating` corrigido de 9.8 → **9.3 (14)** (valor público a 28 Nov).
- **29 Nov — anúncios**: câmara exterior declarada no Airbnb, Booking e VRBO (VRBO: parágrafo na descrição + regra da casa personalizada; não há campo próprio); fotos reordenadas no Airbnb (via menu "Retroceder" por foto) e no Booking (Organização Inteligente **desligada**; reordenar só por drag — feito chamando os handlers do Sortable/vuedraggable em `.photo-list-container`); site com nota real e "poupe até 20%" no topo (`dfd90f4`, `3641ee9`). Detalhe em docs/diagnostico-2026-11-29.md §6.
- **VRBO tarifas +15% (29 Nov, opção B do Bruno — manter promoções e subir tabela)**: Nov-Dez 2026 148 · Jan-Mai 2027 161 · 1-14 Jun 213 · 15 Jun-15 Jul 339 · 16 Jul-31 Ago 365 · 1-15 Set 320 · 16 Set-31 Out 184 · Nov-Dez 2027 160 (era 129/140/185/295/317/278/160/139). Editar por URL `.../p/calendar/616.12119985.7164530/rail/ratesAndDiscounts?selectionStart=AAAA-MM-DD&selectionEnd=…`; o erro "entre e NaN" aparece em certos intervalos (ex.: começar a 1 Set) — partir o intervalo resolve. Logo a seguir o preço público ainda não reflectia a subida (propagação).
- **VRBO preços (29 Nov, sim do Bruno)**: promoção "Reservas antecipadas" (10%, ≥60 dias) **em pausa** (não eliminada) e limpeza 90 → **120 €** (Fees settings, UI en-gb). Continuam activas: "Oferta exclusiva para membros" 10/12/15%, "Dispositivos móveis" 10%, "Última hora" 10% — acumulam (Rita levou duas). 17-24 Jul 2027 para membro: 2 037 € vs site 2 120 €; sem membro 2 458 €. Taxa hóspede adicional 60 €/pessoa a partir do 6.º; animais 200 €.
- **Textos dos anúncios publicados (29 Nov)** → docs/textos-anuncios-2026-11-29.md: Airbnb (título "Villa Solria · T3 na Ria Formosa, deck e vista", 4 secções da descrição, chuveiro exterior removido — **não existe**, AC = split), VRBO (título + descrição EN; traduções manuais antigas por actualizar), Booking (descrição não editável → perfil de anfitrião). Factos confirmados pelo Bruno: máquina de loiça sim, churrasco sim, chuveiro exterior não, cais a 10 min a pé.
- **Fotos (29 Nov, feito)**: o Airbnb guarda os **originais do iPhone 3024×4032** — trocar `a0.muscache.com/im/pictures/…` por `a0.muscache.com/pictures/…`. **Site**: 30 fotos em HD (`2026-11-29-hd-NN.jpg`, NN = sort_order; originais onde havia, Real-ESRGAN ×4 nas Gemini/deck/hero); estado anterior em `photos_backup_20261129` (RLS). **Mesa redonda do deck é a real** (rectangular e mesinha branca já não existem; deck envernizado) — fotos 45-47 certas. **Sofá é preto**: nas Gemini parece cinzento-azulado só por causa do clareamento da edição — é o mesmo sofá, fotos mantidas. Mesa do deck = 4 pessoas, mesa de jantar branca (dentro) = 6. **Booking**: 16 fotos substituídas por HD via input de "substituir" de cada foto (vai para o fim da galeria — reordenar com os handlers do Sortable em `.photo-list-container`); baixa qualidade 17 → 1 (quarto 1200×900 sem original). Booking não deixa ocultar foto sem quarto, só eliminar (confirm nativo bloqueia o Chrome MCP). **Airbnb**: 2 fotos do deck antigo eliminadas, 3 do deck novo carregadas (upload só funciona com o modal "Adicionar fotos" aberto) e reordenadas com "Opções de fotos → Retroceder"; texto "mesa para 6" corrigido na Descrição e em "A sua propriedade" (PT+EN). **VRBO**: já tinha as 3 fotos da mesa redonda e nenhuma do deck antigo (ordenação automática ligada); texto da mesa corrigido na descrição base **e na "English translation"** (esta tinha ainda o texto antigo inteiro — é a que o VRBO mostra a quem navega em inglês; na UI en-gb os campos principais editam essa tradução, na UI pt-pt editam a base). **Booking**: texto da mesa corrigido no perfil de anfitrião (visível em ≤24 h). **VRBO traduções (29 Nov)**: as 11 traduções manuais refeitas a partir do texto novo (ficheiro `docs/vrbo-traducoes-2026-11-29.json`). ⚠️ No editor do VRBO o campo principal é a língua da UI: em `/pt-pt/` edita o **português**, em `/en-gb/` o **inglês** — de manhã o texto inglês tinha ido parar ao campo português; corrigido. Ao mudar o anúncio, actualizar todas as línguas. ESRGAN: correr de dentro de `esrgan/bin` e fora da sandbox.
- **Sync de iCal passou para o Supabase** (migração 026, pg_cron + pg_net, `*/10`): o cron do GitHub (`*/15`) corria só de 6 em 6-9 h em Nov — uma reserva Booking para a própria noite (Yaroslav, 28 Nov) ficou 3 h por ver. Workflow do GitHub fica como reserva. Ver corridas: `cron.job_run_details`, respostas: `net._http_response`.
- **WhatsApp via Mac mini — emparelhado a 28 Nov 22:08** com o número próprio 965 671 411 (WhatsApp normal no iPhone do Bruno, nome "Villa Solria"). Serviço LaunchAgent carregado e `connected`. `settings.notify_owner_whatsapp` = 351960486962 (pessoal do Bruno); teste enviado e entregue (outbox id 1, `sent`). Tudo a funcionar. Pairing por código só funcionou com `browser: Browsers.macOS("Chrome")` — nome personalizado dá "não foi possível ligar".
- **Reservas de canal novas mandam Telegram** (`ical/sync`, `buildNewChannelStayMessage`) — antes só iam ao sino. Aviso imediato do Booking continua a ser a app Pulse.
- **"Próximas limpezas" (WhatsApp, /admin/limpezas)** manda este mês e o próximo, agrupado por mês, com nº de pessoas a entrar (`9a67bfb`). Dez já separado (8 e 24 Dez com troca).
- **Booking junta reservas seguidas num só bloco no iCal** (`4359336`, 3 Nov) — ver secção "📡 O feed do Booking junta reservas seguidas". **Dez separado a 28 Nov** (VS-M-2026-0030…0033, via SQL igual à rota manual): Celia Tena 6-8 → Chen Zhang 8-9, Mitesh Agarwal 22-24 → Erzsébet Fritz 24 Dez-1 Jan; limpezas de troca 8 e 24 Dez criadas. Ainda sem linha de reserva: Celia Perez 8-11 Abr 2027 (5p), António Maia 24-31 Jul 2027 (4+1). Leonor: o Bruno quer mandar-lhe listagens semanais/mensais por WhatsApp automático — por decidir (ver aviso sobre APIs não oficiais na conversa de 3 Nov).
- **Avaliações verificadas no site** (`4de9a3a`, 30 Out): `/avaliar/<guide_token>` (5 línguas, fr via `?lang=fr`), uma por reserva (`reviews.booking_id` + `verified`, migração 025), entra escondida e aprova-se no olho em /admin/reviews; aviso Telegram. Aberta da última noite até 180 dias após a saída (`src/lib/review-window.ts`). Botão no guia a partir da última noite; "Avaliação no site → copiar link" no detalhe da reserva. `reviews` tem 9 avaliações copiadas à mão (Booking/Airbnb/Facebook, Abr 2026); as 3 traduzidas de fallback só entram se faltar alguma com o mesmo nome. Fluxo testado ponta a ponta a 31 Out com reserva de teste (apagada). JSON-LD usa a nota/contagem do Booking (`getChannelRatings`). O email de pedido de avaliação manda para **/avaliar/<guide_token>** desde `aa62df6` (29 Nov); Facebook só para reservas sem token (overrides PT de `settings.review_email_*` só se aplicam à variante Facebook).
- **23 Out — reserva do site VS-2026-0027** (Sebastian Huergo, 7-28 Ago 2027, 5 511 €): webhook correu todo, Stripe cobrou exactamente `total_price`, email ao hóspede entregue, limpeza criada (índice da migração 020 funcionou). **Telegram não chegou** e a causa não é demonstrável — logs da Vercel só guardam ~24 h. `sendTelegramNotification` passou a verificar resposta, repetir e gravar `notifications` `type='telegram_failed'` (`11834fd`). **Email ao dono por cada reserva paga** desde `ec47c92` (`sendOwnerBookingEmail`, destino `settings.notify_owner_email` (carrulo@msn.com desde 24 Out), editável em /admin/settings, escondido da anon pela migração 021). Testado a 24 Out com a VS-2026-0027.
- **Notas das plataformas** (`445d4d6`): uma só fonte, `src/lib/channel-ratings.ts` ← `settings` `booking_rating`/`booking_review_count`/`airbnb_rating`/`airbnb_review_count`, editáveis em /admin/settings. Sem link para os anúncios (comissão). **Falta**: nº de avaliações do Booking e confirmar a nota do Airbnb (site 4.96, anúncio mostrou 4.9 em 10 a 24 Out). Trustpilot avaliado e posto de lado (sem estrelas no Google; GBP proibido para casas de férias).
- **Estadias longas e cães** (`00cb1c8`, 24 Out — decisão do Bruno): limpeza semanal deixou de ser "incluída" em 14+ noites (era oferta deliberada, nunca agendada — **não repor**). Agora é extra opcional a `seasons.mid_stay_cleaning_fee` (100 €): o hóspede escolhe **em que semanas** ("Semana 2 · seg 15 mar"), datas de 7 em 7 dias sem nenhuma a <3 dias da saída (`src/lib/mid-stay.ts`, partilhado form↔API), guardadas em `bookings.mid_stay_dates` (024); webhook cria tarefas `kind=midstay`; o dia exacto combina-se e acerta-se no admin das limpezas (campo "Dia combinado") (`3570149`). Limpeza de saída 120 € (épocas a 125 € na época alta mantidas). Cães aceites: `settings.pet_fee` 150 + `pet_deposit` 200, caução cobrada com a reserva e devolvida no admin (botão "Caução", `/api/bookings/refund-deposit`). Os valores 150/200 também estão escritos em `villa.rules.noPets` e `faq.a4` nas 4 línguas — mudar lá se mudarem. Electricidade em estadias de inverno ficou por decidir. Testado: 58 noites Jan-Fev 2027 = 7 022 € base · 7 722 € c/ limpezas · 8 072 € c/ cão (form = servidor).
- **Lead Donald Hamilton — perdido (5 Nov)**: escolheu uma casa em Tavira com espaço vedado para a cadela (medo de ela fugir ou da maré). Disse que gostou e quer voltar um dia. Objecção a lembrar: **a casa não tem zona exterior vedada** — afecta hóspedes com cão.
- **Sincronização verificada a 24 Out** (Booking + Airbnb no Chrome): todas as reservas batem nos 3 lados — Booking 28-31 Out, 19-21 Nov, 8 Dez, 24-31 Dez fechados no Airbnb e no site; VS-2026-0027 (7-28 Ago 2027) fechada no Booking (import "Villa Solria Website") e no Airbnb; Jan-Fev 2027 livres. **Booking avisa**: 1-6 Ago 2027 (6 noites antes do Sebastian) não se vendem com mínimo de 7 — sugere baixar para 6. **Airbnb realinhado ao Booking a 24 Out** (aprovado pelo Bruno; o Airbnb já está em **host-only** — o hóspede não paga taxa por cima, verificado no anúncio público): 24-31 Out 165 · Nov-Dez 2026 140 · Jan-Mai 2027 155 · 1-14 Jun 205 · 15 Jun-15 Jul 305 · 16 Jul-31 Ago 330 · 1-15 Set 290 · 16 Set-31 Out 175 · Nov-Dez 2027 155 (= tabela Standard do Booking). Antes estava a 180-220 € em Out-Dez 2026 (Airbnb mostrava semelhantes a 89-134 €) e ao preço do site no resto. 9-12 Nov passou de 660 € para 540 € ao hóspede. Airbnb só abre 12 meses à frente (Nov-Dez 2027 "não disponível"). Os pontos 1-2 de "Por fazer" ficam resolvidos por isto. Booking tem **Genius** — visto a 24 Out (Melhore o seu desempenho → Programa de Parceiros Genius): nível 1 10% + **nível 2 15% + nível 3 20% ligados + desconto dinâmico "Sim" (intervalo 0–30%)**. É isto que punha o Booking abaixo do site (1 086 € em Out). **Ajustado a 24 Out** com o sim do Bruno: "10% para Genius Nível 1 e 15% para Nível 2 e 3", nível 3 (20%) off, dinâmico "Não" — pontuação Genius 78 (era 100 com tudo ligado; 62 só nível 1; 86 com nível 2 + dinâmico). Vigiar se as reservas do Booking caem; se caírem, ligar o dinâmico (→86).
- **Sandbox do Claude Code**: `tsc`, `eslint`, `vercel` e `git push` falham com `SecItemCopyMatching -67674` (Keychain) dentro da sandbox — correr fora dela.
- **Active branch**: main. Auditoria completa a 3 Out → **[docs/auditoria-2026-10-03.md](docs/auditoria-2026-10-03.md)** (o que foi corrigido e o que falta, por impacto).
- **Rotas de admin exigem sessão** desde `ae11efc`: no browser usar sempre `adminFetch` (`src/lib/admin-fetch.ts`), no servidor `requireAdmin` (`src/lib/admin-auth.ts`). Rota de admin nova sem isto = aberta ao mundo.
- **🔴 Bruno**: mudar o código da fechadura (esteve público); desligar signup no Supabase; redirect `www` na Vercel; sitemap no Search Console. **Mid Season Autumn está a 5/10/15, não 22/22/22** — o ponto 0 de "Por fazer" não está aplicado.
- **Sábado-a-sábado só em Julho e Agosto**. Só `Peak July` e `Peak August` têm `min_nights 7` + `allowed_checkin_days {6}`. Junho 15-30 e Setembro 1-15 são livres.
- **Sem desconto semanal na época alta** (decisão do Bruno, 3 Set): em Jul/Ago o mínimo já é 7 noites, por isso o desconto caía em 100% das reservas — era um corte de preço disfarçado. Mas **nas plataformas o desconto fica**, porque ajuda a converter; o que se faz é **subir a tabela para o desconto sair de um número maior**, de modo a que o hóspede aterre no mesmo sítio e o site continue o mais barato.
- **Blocker — precisa do Bruno**: a sessão do extranet do **Booking** expira ao fim de pouco tempo e não se introduzem credenciais. Falta lá subir as tabelas (ver abaixo).

## 💳 Reserva de datas durante o checkout (2026-09-04)
Seguíamos metade do padrão da Stripe para *limited inventory*: definíamos `expires_at` e libertávamos em `checkout.session.expired`, mas **nunca reservávamos**. Dois hóspedes podiam pagar as mesmas noites.
- **Hold**: `/api/checkout/session` põe a reserva em `pending_payment` ao criar a sessão. É o estado que o Multibanco já usava e que `/api/booking` já respeita. Se as noites tiverem sido levadas, expira a sessão do Stripe e devolve 409.
- **Release**: o handler de `checkout.session.expired` filtrava só `pending` — agora aceita `pending_payment`, senão o hold ficava preso para sempre.
- **Rede de segurança**: constraint `bookings_no_overlap` (migração 017), `EXCLUDE USING gist (daterange(checkin,checkout) WITH &&) WHERE status in ('confirmed','pending_payment')`. É a única camada que aguenta duas transacções simultâneas. `daterange` é `[)`, portanto saída no dia da entrada seguinte passa.
- **Corrida perdida**: se um pagamento chegar para noites já vendidas, o `fulfillBooking` apanha o erro `23P01`, **não confirma** e avisa por Telegram. O reembolso é manual de propósito — automatizá-lo era decisão do Bruno e ficou por decidir.
- **`session_timeout_min` 1440 → 30** (editável em `/admin/payments`). Com hold, 24h tirava a data do mercado um dia inteiro; 30 min é o mínimo que a Stripe permite.
- **`pending` continua a não bloquear nada** — tentativa abandonada não segura datas, é o comportamento correcto e foi confirmado por teste.
- **Ciclo testado ponta a ponta a 2026-09-04 22:01→22:31** (checkout com MB Way, sem aceitar o pagamento): hold aplicado na criação da sessão · datas protegidas por código e pela constraint (insert conflituoso rejeitado com 23P01) · `checkout.session.expired` disparou aos 30,3 min e pôs a reserva em `cancelled` · datas livres outra vez. **O webhook de expiração está subscrito e funciona** — havia dúvida porque não existia um único cancelamento na BD desde Abril.
- **Avisos "Nova reserva" só quando o pagamento entra** (migração 018). Estavam em `AFTER INSERT`, portanto cada checkout abandonado gerava um aviso falso — havia 13 na BD, desde Maio. Agora: insert com `confirmed` (manuais) ou update para `confirmed` (site).

## 📡 O feed do Booking larga a estadia quando ela começa (confirmado 2026-09-17)
Resolve a dúvida de 4 Set: a reserva da Raquel **não foi cancelada**. O padrão repetiu-se com a Ailsa (16-24 Set), que saiu do feed no próprio check-in. **O iCal do Booking deixa de exportar uma reserva a partir do momento em que a estadia começa.**
- **Consequência**: o sync apaga as `blocked_dates` dessa estadia enquanto o hóspede ainda lá está. O calendário do admin mostra a casa livre com gente dentro.
- **O que salva a situação**: se a estadia tiver linha em `bookings` (como a Ailsa tem), o `/api/booking` recusa na mesma. Se só existir como `cleaning_task` + `blocked_dates`, ficava à venda — ver a correcção abaixo.
- **Por decidir**: proteger as `blocked_dates` de estadias em curso no sync, ou aceitar e confiar na linha de `bookings`. Hoje depende de o Bruno ter criado a reserva à mão.
- **2026-10-02 — calendário público era a quarta porta** (`0959e9c`): `/api/blocked-dates` só lia `blocked_dates`, por isso o Luis (29 Set-12 Out, Booking) aparecia livre no site a partir do check-in. Agora junta as noites de `bookings` `confirmed`/`pending_payment`. O endpoint também devolvia a `note` (nomes de hóspedes) a qualquer visitante — retirado.

## 📡 O feed do Booking junta reservas seguidas (confirmado 2026-11-03)
- O iCal do Booking exporta **séries de noites fechadas**, não reservas. Celia 6-8 Dez + Chen 8-9 Dez chegam como **uma** VEVENT 6-9 Dez; Mitesh 22-24 Dez + Erzsébet 24 Dez-1 Jan como uma 22 Dez-1 Jan. Visto no feed em bruto — o nosso parser não junta nada.
- Quando entra uma reserva colada a outra, o UID do bloco muda: a tarefa antiga (Chen, 8 Dez) foi apagada e nasceu outra com o bloco todo, com um aviso "Nova reserva Booking" que parece uma reserva só.
- **Consequência**: uma limpeza só, no fim do bloco. As de troca (8 e 24 Dez) não existem até alguém separar as reservas.
- **Como separar** (`4359336`): em /admin/bookings abrir o bloco → "Reserva importada do calendário" → as datas e o nº de pessoas passaram a ser editáveis (limitados ao bloco). **Começar pelo hóspede que chega primeiro**, depois reabrir o bloco para o seguinte. Só quem sai no último dia do bloco adopta a tarefa do iCal; os outros ficam com tarefa própria (`booking_id`, sem `external_ref`), que o sync não toca. O sync deixou de repor o `checkin_date` em tarefas adoptadas.
- Não há maneira de o detectar só pelo iCal; os nomes vêm da app/extranet do Booking. Separar sempre que um bloco tiver mais de um hóspede.

## ✅ 2026-09-17 — uma só resposta à disponibilidade
A casa tem **duas** fontes de ocupação e cada porta consultava a sua. Foi assim que noites já vendidas ficaram à venda.
- `bookings` — reservas do site e as que o Bruno cria à mão.
- `blocked_dates` — escrita pelo sync de iCal. **Reservas de canal que nunca viraram linha de `bookings` existem só aqui.**

**`src/lib/availability.ts` → `findAvailabilityConflict()`** lê as duas e é agora a única porta. Usada por `/api/booking`, `/api/bookings/manual` e, na forma de pintura, pelo calendário do admin.

O que estava partido antes disto:
- **`/api/booking`** só via `bookings`: três estadias futuras estavam à venda no site — Airbnb 28 Set-10 Out, Booking 24 Dez-1 Jan, Booking 24-31 Jul 2027. Escapou por acaso: as estadias que o Bruno converte em reserva manual ficavam cobertas.
- **`/api/bookings/manual`** só via `blocked_dates`: uma reserva manual podia cair em cima de um hold de checkout e apanhar a constraint em bruto (500) em vez de mensagem legível. A excepção ao enriquecer estadia importada mantém-se, agora como opção `ignoreBlockedDates`.
- **Calendário** só via `blocked_dates`, e por isso mostrava a casa livre com a Ailsa lá dentro. Passa a pintar também das reservas confirmadas, traduzindo `bookings.source` (`booking`/`airbnb`) para o rótulo `<canal>_ical` que a legenda e o `colorOf` usam.
- **Calendário escondia o passado**: tinha `.gte('date', today)`, portanto qualquer mês anterior aparecia vazio. Foi isto que levantou a questão — a estadia da Raquel parecia apagada, mas os dados estavam intactos.

**Porque aconteceu** (arqueologia): `/api/booking` nasceu a 6 Abr, quando `bookings` era a única fonte e a verificação estava completa. O sync de iCal entrou a 11 Abr e criou a segunda fonte sem ninguém voltar a essa porta. A 22 Abr a rota manual nasceu já a ver `blocked_dates` — corrigiu-se o caminho novo e não se olhou para o antigo. A 1 Mai a verificação pública foi mexida outra vez e a omissão passou despercebida. Cinco meses e meio.

## 🔴 Resolvido 2026-09-04 — limpezas invisíveis por auto-agrupamento
- **Sintoma**: a mensagem de 5 Set dizia *"não entra ninguém a seguir"* no dia em que a Raquel fazia check-in.
- **Causa**: a tarefa de limpeza dela tinha `linked_to_booking_id = booking_id`, ou seja agrupada consigo própria. Linhas agrupadas são filtradas de todas as consultas de limpeza (a "mãe" é que fica com a limpeza) — aqui a mãe era a própria linha, portanto escondia-se. E como o `isTurn` deriva as chegadas das tarefas **visíveis**, a entrada da Raquel deixava de existir para o gerador da mensagem.
- **Alcance**: **13 tarefas** assim desde Junho 2026. Todas reapareceram com `cleaning_done = false` e por pagar — **verificar com a Leonor se alguma dessas limpezas ficou por pagar**, e fechar as antigas no ledger.
- **Fechado em três sítios**: constraint `cleaning_tasks_no_self_link` (migração 016); `/api/bookings/manual` exclui do update em massa a tarefa que já pertence à reserva; `/api/bookings/link-external` devolve 400.

## 📹 Videovigilância (2026-09-04)
- Uma câmara **exterior na entrada**, a apanhar porta e fachada. **Só imagem, sem áudio**, retenção **7 dias**, só a nossa propriedade. Base legal: interesse legítimo.
- **Aviso em duas camadas** (o que o RGPD recomenda): no guia, secção `cctv` (sort 25), ficam três linhas — o que é, que não grava som, que não há câmaras no interior, 7 dias — mais link para a política. O detalhe legal completo (finalidade, base legal, destinatários, direitos) vive só na política de privacidade do site. Ambos nas 4 línguas.
- O texto longo no guia foi tentado primeiro e o Bruno rejeitou-o: num guia de hóspede lê-se como aviso e assusta, em vez de tranquilizar.
- **A CNPD não é mencionada no guia** (decisão do Bruno — não quer encaminhar hóspedes para lá). A menção obrigatória ao direito de reclamar vive na secção geral de direitos da política de privacidade, que é onde a lei a exige; tirá-la de lá seria uma falha real.
- **Promessa assumida ao hóspede**: *"desligamos a gravação durante a estadia se o pedir"*, no guia e na política. Tem de ser cumprida quando alguém pedir — se deixar de ser possível, o texto tem de sair primeiro.
- **⚠️ Falta fora do código** — nenhum destes é coisa que se resolva no repositório:
  1. **Divulgar nos anúncios antes da reserva.** O guia só chega depois de reservar; o Airbnb exige que câmaras exteriores estejam declaradas no anúncio (e proíbe as interiores desde 30 Abr 2024). Booking e VRBO também têm campo próprio. Hoje não está em nenhum.
  2. **Placa física visível na entrada**, antes de se entrar na zona vigiada — é exigência da CNPD, não basta o aviso escrito.
  3. Confirmar que o enquadramento não apanha via pública nem casa de vizinhos; se apanhar, mascarar essa zona.

## 📖 Guia do hóspede
- **Francês (27 Out)**: o guia fala fr, o resto do site não (next-intl só pt/en/es/de). Guia fr = `/en/guia/<token>?lang=fr`, ou automático se `bookings.language = 'fr'`. Conteúdo em `title.fr`/`body.fr`/`description.fr` — **ao editar o guia, editar as 5 línguas**. Admin: FR na língua do guia, link via `guideUrl()` e mensagem de WhatsApp em francês.
- Conteúdo em `guide_sections` (Supabase), corpo em jsonb `{pt,en,es,de,fr}` — **editar as 5 línguas sempre**. O `media_url` é um campo único, para uma foto/vídeo por secção.
- **Blocos dobráveis**: `:::details Título` … `:::` no corpo abre um `<details>` dentro da própria secção. Usar isto em vez de mandar o hóspede para outra página — o guia tem um token na URL, as páginas do site não têm caminho de volta, e no telemóvel abre-se muitas vezes dentro do WhatsApp, onde sair é viagem sem regresso.
- **Fotos dentro do texto**: `![alt](url)` no corpo. As do nosso bucket passam pelo `/_next/image` (AVIF/WebP + CDN); outras origens são servidas tal e qual, porque o `next.config` só autoriza o host do Supabase. Imagens são tratadas antes dos links no `renderMarkdown`, senão `![a](b)` casa com o padrão de link.
- **Storage**: bucket público `property-photos`, prefixo `guide/`. O upload precisa da **service_role JWT legada** — as chaves novas `sb_secret_…` do `.env` dão "Invalid Compact JWS" no Storage. Buscar em `GET https://api.supabase.com/v1/projects/<ref>/api-keys?reveal=true` com o PAT.
- A Management API está atrás da Cloudflare: **enviar sempre `User-Agent`**, senão devolve 403 code 1010.
- Fotos de iPhone vêm com EXIF `orientation=6`: aplicar a rotação aos pixels (`ImageOps.exif_transpose`) e gravar sem EXIF, senão o sharp e o browser podem rodar duas vezes.

## 📲 WhatsApp automático (montado 2026-11-28)
- **Envio**: Vercel/pg_cron só inserem em `whatsapp_outbox`; o Mac mini (`ssh mac-mini-de-bruno`) corre `~/villa-solria-whatsapp/index.mjs` (Baileys 7, protocolo WhatsApp Web, **número próprio — nunca o dos hóspedes**: risco de bloqueio) e envia a cada 10 s, até 5 tentativas. Nada no Mac mini é acessível de fora.
- **Acesso à BD do Mac mini**: role `wa_sender` (só SELECT/UPDATE em `whatsapp_outbox`, RLS), password só em `~/villa-solria-whatsapp/.env` (chmod 600). Testado: `bookings` dá permission denied.
- **Serviço**: LaunchAgent `~/Library/LaunchAgents/com.villasolria.whatsapp.plist` (KeepAlive, logs `out.log`/`err.log`, estado em `status.json`). Só corre com o utilizador `bruno` com sessão iniciada. Node do nvm v24.14.0. Mac mini sem sudo/brew/docker — por isso não é WAHA/Evolution.
- **Emparelhar**: pôr `WA_PAIR_NUMBER=351XXXXXXXXX` no `.env`, `launchctl load ~/Library/LaunchAgents/com.villasolria.whatsapp.plist`, ler o código em `status.json` → no telemóvel do número novo: WhatsApp → Dispositivos ligados → Ligar com número de telefone. Se for desligado no telemóvel, o serviço apaga `auth/` e volta a pedir emparelhamento.
- **Mudanças nas limpezas** (migração 030, `/api/cron/cleaning-changes`, pg_cron `*/10`): compara a agenda com a última lista enviada (`settings.notify_cleaner_list_sent`) e, quando muda (reserva nova, cancelamento, bloco separado), manda à Leonor a **lista completa** com o que mudou marcado (🆕/✏️/❌, "passou para" se 1 sai e 1 entra). Espera 10 min sem novas mudanças (`notify_cleaner_list_pending`). Lista do dia 1 passou a levar todas as limpezas futuras; a de segunda continua só a semana. Testado a 28 Nov com o nº do Bruno.
- **Vigia** (migração 029, pg_cron `whatsapp-watchdog` `*/15`): mensagem `pending` há >30 min ou `failed` nos últimos 15 min → Telegram "WhatsApp da Villa Solria parado", no máximo 1 a cada 6 h (`settings.notify_wa_alert_at`). Testado a 28 Nov. Causa típica: iPhone ~14 dias sem abrir o WhatsApp do 965 671 411 → Mac mini fica em `pairing` → reemparelhar.
- **O que envia**: (1) cada `sendTelegramNotification` vai também para `settings.notify_owner_whatsapp` se preenchido (prefixo `notify_` escondido do anon); (2) `/api/cron/cleaning-digest?scope=week|month` → `cleaner_phone`, segundas e dia 1 às 08:00 UTC, protegido por `CRON_SECRET` (Vercel) = Vault `cron_secret`. Semana sem limpezas não manda nada.

## 🧹 Mensagem de WhatsApp para a empregada
- **Usar sempre `api.whatsapp.com/send`, nunca `wa.me`.** O wa.me redirecciona por `web.whatsapp.com` e no Chrome desktop descodifica o texto duas vezes: todos os emojis (3 e 4 bytes) chegam como `�`, enquanto os acentos de 2 bytes passam. Já tinha mordido no guia do hóspede (`src/app/admin/bookings/page.tsx`) e voltou a morder em `src/lib/whatsapp.ts` a 3 Set 2026.
- **O berço não faz parte da descrição do quarto.** É a coluna `cleaning_tasks.needs_cot` (migração 015), com interruptor no modal *Instruções p/ limpeza*. Desligado por omissão. `COT_ROOM`/`COT_LABEL` em `src/lib/villa-rooms.ts` dizem em que quarto fica.

## 💶 Regra de preços por canal (definida a 2026-09-03)
Preço do site é a base. Cada canal sobe a tabela o suficiente para absorver o **seu próprio** desconto semanal, de modo a que o hóspede pague sempre ~+10% face ao site.
| Canal | Comissão | Desconto semanal | Tabela |
|---|---|---|---|
| Site | Stripe ~1,5% | **0% na época alta** | preço base |
| Booking | 15% (nós) | plano *Weekly Rate* −5% | site × 1,10 ÷ 0,95 |
| VRBO | 8% (nós) | 10% por intervalo de datas | site ÷ 0,90 |
| Airbnb | 3% + ~14% ao hóspede (host-only 15,5% a partir de 13 Out 2026) | 8% **global**, não dá por datas | site ÷ 0,92 |

**Comparação medida a 3 Set 2026** (17-24 Jul 2027, 7 noites): site 1 945 € · Booking 2 089 € · Airbnb 2 295 €. Confirmou que **o Airbnb é hoje o mais caro para o hóspede** — a taxa dele é somada por cima, a do Booking sai do nosso preço. A 13 Out isto inverte-se e o Airbnb passa a ser o mais barato se não se subirem as tarifas.

## ✅ Feito a 2026-09-03
- **Site**: `weekly_discount = 0` nas 5 épocas altas (High Season 2026, High Season 15-30 Jun 2027, Peak July, Peak August, High Season September). Quinzenal 10% e mensal 15% mantidos.
- **VRBO**: tabela subida e desconto semanal reposto a 10% — 15 Jun-15 Jul **295** (→265,50) · 16 Jul-31 Ago **317** (→285,30) · 1-15 Set **278** (→250,20). Fora da época alta: Out 2026 150 · Nov-Dez 2026 129 · Jan-Mai 2027 140 · 1-14 Jun 185 · 16 Set-31 Out 160 · Nov-Dez 2027 139.
- **VRBO**: reserva antecipada 12 → **18 meses** (os 12 punham tudo depois de 3 Set 2027 como "Unbookable" — não era o Booking; os 24 abriam Abr-Set 2028 à tarifa-base de 240 €, sem épocas definidas, ~25% abaixo do equivalente de 2027). 18 meses cobre até Mar 2028, que é tudo o que temos com preço. MarketMaker desligado.
- **Booking**: tabela do Standard Rate subida na época alta para a *Weekly Rate* (−5%) aterrar no preço-alvo — 15 Jun-15 Jul **305** (→289,75) · 16 Jul-31 Ago **330** (→313,50) · 1-15 Set **290** (→275,50). Fora da época alta mantém-se site × 1,10: 1-14 Jun 205 · Fev 155 · 16 Set-31 Out 175 · Nov-Dez 2027 155 · Out 2026 165 · Nov-Dez 2026 140.
- **Site**: `booking_open_until` 30 Set 2027 → **31 Dez 2027**. Estava a fechar o canal directo três meses antes do Booking e do VRBO, que já vendiam Out-Dez 2027.
- **Booking**: aberto **1 Out → 31 Dez 2027** (o fecho longo do feed caiu de 519 para 62 noites; só resta 1 Jan-3 Mar 2028, que o site também não vende). Mínimo 7 noites em 1 Jul-31 Ago 2027 nos 3 planos.

## 📋 Por fazer
0. **(2 Out 2026) Paridade partida em Outubro**: cliente viu 12-20 Out a **1 086 € no Booking** e **1 200 € no site** (8 × 150 = 1 200 − 10% semanal = 1 080 + limpeza 120). A tabela do Booking (165 × 8 −5% = 1 254) não explica os 1 086 → há promoções a acumular no extranet (Genius / Mobile / Late deal?) ou a limpeza não é cobrada lá. Verificar. **Resposta aplicada**: Mid Season Autumn 2026 passou a 22/22/22 (12-20 Out → 1 056 €). A Mid Season Jun 2026 já estava a 22/22/22 desde Abril. Nota: `seasons.updated_at` não se actualiza sozinho — não serve para saber quando houve edições. **O site não tem vouchers nem link de pagamento para preço negociado** — a rota manual grava `payment_status: 'paid'` e não passa pelo Stripe.
1. **Airbnb — absorver o desconto semanal na época alta**. O desconto por duração (8%) é **global**, não dá por datas, por isso a única via é subir a tabela de Jul/Ago ~8,7% (÷0,92). **Decisão pendente do Bruno**: fazer já, ou juntar à subida de 13 Out (ver 2) e fazer uma só — evita duas subidas seguidas no mesmo anúncio em seis semanas.
2. **Airbnb — 13 Out 2026**: subir todas as tarifas ~18,3% (÷0,845) quando entrar a comissão host-only de 15,5%. Se se juntar o ponto 1, a época alta sobe ~28,5% composto e o resto 18,3%.
3. **Airbnb**: decidir se a restrição **global** de check-in ao sábado fica ligada (com o âmbito reduzido a Jul/Ago faz menos sentido).
4. **⚠️ Booking, vigiar**: a *Dynamic restriction rule* "For unsold nights, next 60 days, min. length of stay 1 night" está ligada e vai **anular o mínimo de 7 noites** quando Jul/Ago 2027 entrar na janela dos 60 dias. Desligar em Maio 2027 ou aceitar noites soltas de última hora.

## 🧰 Notas de extranet (poupam tempo)
- **VRBO**: usar sempre a UI **em inglês** (`vrbo.com/p/...`, sem `/pt-pt/`) — em pt-PT há um bug de i18n que rejeita preços com "Introduza um preço entre e NaN". Selecção com preços diferentes liga sozinha o *Customize by night of week*: desligar primeiro. Tarifa e desconto semanal editam-se no mesmo painel *Rates and discounts*, por intervalo de datas.
- **Booking**: os campos de data aceitam texto `YYYY-MM-DD` — pôr a **data final primeiro**, depois a inicial. Abrir datas fechadas exige preço no Standard Rate. **Não existe** restrição de dia de chegada/saída: a *List view* com `Restrictions` só expõe *Minimum length of stay* e *Min. advance reservation*. Planos: Standard `54189435` · Weekly `54189437` (−5%) · Totalmente flexível `63117029` (+10%). hotel_id 14039693, room_id 1403969301.
- **Airbnb**: o multicalendário não renderiza ("Invalid date"); os descontos por duração são **globais**, não por datas. Anúncio 53089334.

## 🏠 A casa (fonte de verdade: `src/lib/villa-rooms.ts`)
- Q1 **Principal** — 1º andar, cama queen + berço
- Q2 **Casal** — 1º andar, cama de casal 1,40 m
- Q3 **Duplo** — rés-do-chão, 2 camas individuais
- Lotação 6 pessoas + bebé · 2 casas de banho, cozinha pequena, sala, sala de jantar, varanda, terraço
- Saída ≤11h · limpeza 11h-16h quando há entrada no mesmo dia · entrada ≥16h
- Casa toda = 2 pessoas × 2h = 4 h-pessoa (número dela). Estimativa: 2,5 h-pessoa de áreas comuns + 0,5 h por quarto. **A estimativa é só para o Bruno, nunca vai na mensagem** — mostrá-la ancorava as horas que ela reporta.

## ✅ Resolvido — site → VRBO iCal import (2026-09-01)
- **Causa**: no VRBO, em *Configurações → Disponibilidade → Sincronização do calendário → Calendários importados*, só existiam `Airbnb` e `Booking.com`. **O villasolria.com nunca lá foi adicionado.** Não era o feed nem o parser — as tentativas de Abril (`e8fd2c3`, `e7b752b`) atacaram o problema errado.
- **Correção**: adicionado `Villa Solria Website` → `https://villasolria.com/api/ical/villa-solria.ics`. VRBO confirmou "Operação concluída" e sincronizou logo — o dia 3 Set passou de `Bloqueado` a `Bloqueado + Importado` (estadia do Kiko a chegar pelo feed). VRBO ressincroniza a cada ~30 min.
- **Bloqueio manual do VRBO apagado (2026-09-01)**: o `Bloquear 8/08 → 5/09` (28 noites) foi eliminado — já era redundante com o import. Agosto ficou com as barras `Villa Solria Website` (8-15, 15-22, 22-29) e 1-4 Set continuam fechados via `Importado, 29 Ago → 5 Set`. Nenhuma data abriu.
- **Conflito residual 1-2 Set (cosmético)**: dois calendários *importados* na mesma noite — site (Kiko 29 Ago→5 Set) + Airbnb (1→2 Set). A origem é um **bloqueio órfão no Airbnb em 1-2 Set 2026 e 1-2 Set 2027**, sem reserva associada. Apagá-lo no Airbnb limpa o aviso.
- **Booking também estava OK**: calendário do Booking com 12 Set `Fechado` e barra `Villa Solria W…`, 1-4 Set `Fechado` (Kiko). As três ligações do painel *Sincronizar calendários* do Booking estão `OK`.
- **Mapa final**: site→Airbnb ✅ · site→Booking ✅ · site→VRBO ✅ (desde hoje) · Booking→Airbnb/VRBO ✅.

## 📍 Previous State (updated 2026-09-01 21:05)
- **Active branch**: main — working tree limpo, sincronizado com `origin/main` (`5b6eb30`). Sem trabalho em curso desde 18 Mai.
- **Open PRs**: none
- **Último trabalho (18 Mai)**: calendário do `/cleaning` — dias de chegada destacados, range "ocupado" já exclui o dia de check-in, legenda corrigida (`9c88efb`, `5b6eb30`); fim de `cleaning_task` duplicada ao enriquecer reserva iCal em `src/app/api/bookings/manual/route.ts` (`a6057eb`).
- **Blockers**: campanhas Meta continuam PAUSADAS desde 6 Mai (ver Previous State) — validação CAPI nunca foi feita.
- **⚠️ Sessões abertas em subpastas**: abrir o Claude Code dentro de `villa-solria/docs` cria um projeto separado (`~/.claude/projects/-Users-kontrolsat-Projects-villa-solria-docs`) e o histórico/memória não se junta ao do projeto. Abrir sempre na raiz `~/Projects/villa-solria`.
- **⚠️ claude-mem parado**: última observação gravada em `~/.claude-mem/claude-mem.db` é de 2026-04-28 e nunca existiu projeto `villa-solria` lá. O handoff fiável é este CLAUDE.md.

## 📍 Previous State (updated 2026-05-15 22:10)
- **Cleaning model change (2026-05-15)**: `cleaning_date` agora = checkout day (não check-in). Hóspede sai ≤11h, empregada limpa 11h-16h, nova entrada ≥16h. Aplicado em iCal sync + Stripe webhook + manual bookings + admin backfill. 17 tarefas futuras unlinked migradas via UPDATE. Commit `8d9334c`.
- **Cleaner mobile UI simplified (2026-05-15)**: `/cleaning` perdeu checklist de 14 itens + upload de fotos. Fica só lembrete + Roupas + Notas + botão Fechar. Fotos pedidas via WhatsApp. Commit `2846d7a`.

## 📍 Previous State (updated 2026-05-06 21:30) — Meta Ads
- **Active branch**: main (clean — commit `96965c7` em prod)
- **Open PRs**: none
- **In-flight work**: Campanhas Meta **PAUSADAS** desde 6 Mai 21:25 para validar CAPI ponta-a-ponta antes de relançar. Próximos passos:
  1. **Reserva de teste programática** (Stripe test mode) → confirmar `InitiateCheckout` + `Purchase` browser↔CAPI dedup no Events Manager · Event Match Quality ≥7/10.
  2. **Relançar com `OUTCOME_SALES`** optimizando `Purchase` (mesmo €5/d cada PT/EN, mesmo criativo).
  3. Adicionar **adset de retargeting LPV últimos 30d** (~1 216 pessoas guardadas) com criativo "Datas Maio/Junho — desconto vs Booking".
  4. Aceitar lag normal de vacation rentals — primeiras Purchases tipicamente entre dia 14-21.
- **Blockers**: nenhum.
- **Last deploy**: `96965c7` (Meta CAPI server-side) → Production (Vercel) on 2026-05-05
- **Meta CAPI status**: ✅ token gerado em `Set up without Dataset Quality API` (não toca em pixel Kontrolsat) e gravado em `settings.meta_capi_token` (Supabase, 207 chars, prefixo `EAARpuU…`). `meta_test_event_code` vazio.
- **FB Ads (Bruno Carrulo `act_2080974932079132`) — TODAS PAUSADAS desde 6 Mai 21:25**:
  - PT: campaign `120253240193200586` (PAUSED) / adset `120253240193170586` / ad `120253240193150586` — €5/d, PT video ID `2576195622801046`, targets PT 30+
  - EN: campaign `120253316714670586` (PAUSED) / adset `120253316714660586` / ad `120253316714680586` — €5/d, `villa-solria-en.mp4`, targets UK+DE+NL 30+
- **Orphan MCP campaign** (PAUSED, sem ad): `120253316804090586` / adset `120253316811480586` — pode apagar
- **Spend total 1-6 Maio**: €78,59 · ~60k imp · ~1 800 link clicks · ~1 216 LPV · **0 InitiateCheckout · 0 Purchase**. Audit Supabase confirma 0 visitantes externos passaram do "Reservar". Decisão: pausa enquanto se valida CAPI; ciclo decisão vacation rental é 2-4 semanas, não é problema de CRO ainda.

## 🧾 Faturas B2B (manual via Portal das Finanças)
- **Captura**: botão "+ Dados de fatura" no modal de reserva (tanto detalhe como quick-create externo) → guarda `invoice_details` JSONB em `bookings`. Campos: company, vat, address, postal_code, city, country, email, amount, issued_at.
- **Lembrete**: `<PendingInvoicesBanner />` no topo de `/admin/bookings` lista reservas com checkout hoje/amanhã com `invoice_details` preenchido e `issued_at = null`. Cada linha mostra nome, empresa, NIF e valor.
- **Emissão**: Bruno emite **fatura-recibo (modelo 6, Cat. B)** manualmente no Portal das Finanças e envia ao hóspede via Resend/email pessoal. Depois marca "✓ Marcar como emitida" no admin (stamp `issued_at`).
- **Migração futura para API**: quando >5 faturas/mês, considerar **Moloni** (REST API, ~€8/mês, certificado AT, popular para AL). Outras opções: InvoiceXpress, Vendus, JustGo. NÃO existe API directa da AT para Cat. B individuais — só software certificado.
- **Schema**: `supabase/migrations/007_booking_invoice_details.sql` (JSONB + partial index `bookings_invoice_pending_idx`).

## 📡 Meta CAPI (server-side conversions)
- **Helper**: `src/lib/meta-capi.ts` — `sendMetaEvent(name, userData, customData, { eventId, eventSourceUrl })`
  - Hash automático SHA-256 (em, ph, fn, ln, ct, country)
  - Lê `meta_pixel_id` + `meta_capi_token` (+ `meta_test_event_code`) de `settings`, com cache de 60s
  - `extractClientContext(request)` extrai `client_ip`, `user_agent`, `_fbp`, `_fbc` de Next.js Request
- **Eventos ligados**:
  - `InitiateCheckout` server-side em `src/app/api/checkout/session/route.ts` (POST) — alta qualidade de match (apanha IP/UA/fbp do utilizador)
  - `Purchase` server-side em `src/app/api/stripe/webhook/route.ts` (`fulfillBooking`) — sem IP/UA mas com email + telefone hashed
- **Dedup browser↔server**: `event_id` determinístico via `eventIdFor.purchase(bookingId)` / `eventIdFor.initiateCheckout(bookingId)`. Browser envia o mesmo `eventID` em `trackMetaEvent` (`Analytics.tsx` move-o para a 4ª posição do `fbq`).
- **Privacy**: `meta_capi_token` NUNCA é exposto em `/api/settings/tracking` (esse endpoint só lê `ga4_measurement_id` e `meta_pixel_id`). O token só é lido no servidor.

## ✅ Recently resolved (May 2026)
- **FB Ads EN campaign launched** (May 1): Duplicado do PT via Ads Manager, vídeo EN uploaded manualmente, copy EN, targeting UK+DE+NL. Limitação confirmada: meta-ads MCP em `development_access` tier — não cria creatives live (error_subcode 1885183). Workflow híbrido (browser + MCP read) é o único viável até App Review.

## ✅ Recently resolved (Apr 2026)
- **Booking grouping** (Apr 25): Manual link of split iCal events into a single grouped stay. Migration 002 (`linked_to_booking_id`) + 003 (`linked_to_external_*`). Multi-select "Agrupar reservas" modal in `/admin/bookings`. Cleaning views (admin, public, daily email) extend the head's range to span the whole group. Confirm dialog on Desligar.
- **iCal sync correctness** (Apr 25): Booking iCal events all treated as reservations (their feed only emits "CLOSED - Not available"). Airbnb still filters block markers. Auto-merge of contiguous events was tried and reverted — manual link is the correct UX. `stay_checkout_date` now stays in sync when feed range changes.
- **Bookings list** (Apr 25): Shows website + Booking + Airbnb in one list, sorted by check-in, with `Activas` / `Histórico` filter. Past stays auto-hide.

## 🏗 Architecture
- **Next.js 16** (App Router, RSC). Read `node_modules/next/dist/docs/` before assuming v13/14 patterns.
- **Supabase** Postgres + auth. Project ref: `esqkhahcifdtthnvlyos`.
- **Vercel** auto-deploy from `main`. Public domain: `villasolria.com`.
- **Stripe** for website bookings + refunds.
- **Resend** for transactional emails (pre-arrival, review requests). O email diário de limpeza foi removido em 2026-09-01.

## 📂 File map
- `src/app/admin/bookings/page.tsx` — unified reservations list + grouping UI
- `src/app/admin/cleaning/page.tsx` — ledger + plano de quartos + botões de WhatsApp (única UI de limpezas)
- `src/lib/villa-rooms.ts` — quartos, camas, lotação (mudar aqui se a casa mudar)
- `src/lib/cleaning-message.ts` — texto das mensagens (turnover, midstay, próximas limpezas)
- `src/lib/cleaning-cost.ts` — estimativa de horas e peso da roupa
- `src/lib/whatsapp.ts` — links `wa.me`
- `src/app/api/ical/sync/route.ts` — Booking + Airbnb iCal pull
- `src/app/api/bookings/link-external/route.ts` — set/clear cleaning_task links
- `src/app/api/bookings/manual/route.ts` — admin-created bookings
- `supabase/migrations/` — DDL files (025 is the latest)

## 🧪 Testing / Deploying
- Type-check: `npx tsc --noEmit`
- Lint: `npx eslint src/app/admin/bookings/page.tsx`
- Deploy: push to `main` → Vercel builds automatically (~60-90s)
- iCal manual resync: `curl -s https://villasolria.com/api/ical/sync`
- Visitas por país/página (Vercel Web Analytics, sem cookies — conta todos): `vercel api "/v1/query/web-analytics/visits/aggregate?projectId=<.vercel/project.json>&teamId=<orgId>&since=ISO&until=ISO&by=country&filter=country%20eq%20%27GB%27"` (fora da sandbox). Logs da Vercel só guardam ~1 h; GA4 só conta quem aceita cookies.
- DDL via Supabase Management API: `POST https://api.supabase.com/v1/projects/esqkhahcifdtthnvlyos/database/query` with PAT from `.secrets/supabase-pat` (neste repo, gitignored). Always run `NOTIFY pgrst, 'reload schema'` after ALTER TABLE so the JS client sees the new columns.

## 🎨 Skills de design (instaladas no projecto a 2026-10-04)
- `.claude/skills/`: `emil-design-eng`, `design-taste-frontend`, `impeccable` (fixadas em `skills-lock.json`). Impeccable também pôs agentes em `.claude/agents/` e hooks em `.claude/settings.local.json`: corre o detector depois de cada Edit/Write de UI e uma passagem completa no fim do turno. Antes de a usar a sério: `/impeccable init`.
- MCP: o `playwright` já está no scope do utilizador; o Figma vem do plugin e precisa de autorização em `/mcp`.

## 🔐 Secrets location
- Supabase PAT: `.secrets/supabase-pat` (cópia própria desde 2026-10-04; o mesmo token vive em `~/Projects/kontrolsat/prestashop-mcp-server/.secrets/` — se rodar, actualizar os dois)
- Other env: in Vercel project settings (`SUPABASE_*`, `STRIPE_*`, `RESEND_*`, etc.)

## 🧠 Domain notes
- **Single property** — there is never more than one stay at a time. Date-range overlap between two reservations means they're the same guest split across channels.
- **Booking.com iCal quirk**: every reservation comes through as `SUMMARY:CLOSED - Not available` with no guest name. We render those as "Booking.com (sem nome)".
- **Airbnb iCal**: real reservations have `SUMMARY:Reserved`; blocks are `Not available` / `Airbnb (Not available)` and never become cleaning_tasks.
- **Linked cleaning_tasks**: rows with `linked_to_booking_id` OR `linked_to_external_ref` set are hidden from cleaning queries — the parent owns the cleaning. Sync also refuses to delete linked rows even if the source feed drops them.
