# Channel manager para a Villa Solria (ticket #11, 6 Dez 2026)

**Recomendação: Beds24.** É o mais barato que liga Booking, Airbnb e Vrbo por API oficial e manda os dados da reserva ao nosso sistema por webhook.

| | Beds24 | Smoobu | Lodgify | Channex |
|---|---|---|---|---|
| Preço por mês (1 casa, 3 canais) | ~19,85–20,50 € s/IVA, sem comissões | 28 € Prepaid (29 € Flex + 0,9%/reserva) | não confirmado (26–62 $ em sites de terceiros, possível 1,9%) | 130 $ + 0,50 $/unidade |
| API | v2 grátis em todos os planos (100 créditos/5 min) | Full API no Prepaid (HMAC) | existe | só API |
| Webhook | sim (reserva nova/alterada/cancelada, com mensagens) | sim (incl. newMessage) | sim | sim |
| Vrbo | API oficial | **só iCal** | API | não listado |

**O que chega por API no Beds24**: entrada, saída, hora de chegada, nome, adultos/crianças, email, telefone, preço, sinal, estado, canal, mensagens.

## O que as plataformas escondem
- **Booking**: desde 28 Set 2026 **não envia o telefone a nenhum channel manager**. O telefone só aparece no extranet e na Pulse. O email continua a ser o alias `@guest.booking.com`. Consequência para o ticket #5: o telefone das reservas do Booking continua a ser colado à mão.
- **Airbnb (API)**: nome, pessoas e preço; telefone real segundo terceiros (confirmar numa reserva); email não.
- **Vrbo (API)**: email sim; telefone por confirmar (o email do Vrbo que já lemos traz-no).

## Riscos da mudança
- **Airbnb**: usa-se iCal **ou** API, nunca os dois. Bloquear as datas no Beds24 antes de ligar e escolher o modo «Prices & Availability», não «Everything».
- **Vrbo**: o Beds24 sobrescreve preços e conteúdo, e só entram as reservas feitas depois de ligar. As tarifas e promoções de 29 Nov têm de ser refeitas lá.
- **Booking**: os preços passam a ser geridos no Beds24, por isso é preciso recriar os planos Standard, Weekly e Flexível.
- **Reservas do site**: `POST /bookings` no Beds24 quando o pagamento entra, ou o Beds24 importa o `villa-solria.ics`. O feed do site deve passar a exportar só as reservas diretas, o que acaba com o eco do Booking.
- **Duplos**: trocar um canal de cada vez, numa altura calma. A constraint `bookings_no_overlap` fica como rede de segurança.

## Piloto (cerca de 2 semanas; o teste do Beds24 não pede cartão)
1. Conta Beds24 com 1 quarto, a importar por iCal os 3 feeds e o do site. Nada muda nos canais.
2. Webhook para uma rota nova que só grava em `cm_bookings_shadow`.
3. Ligar o Booking primeiro, com os preços atuais, e comparar durante 1 semana com o iCal e o leitor de emails. Antes disto, perguntar ao suporte se há modo «só importar».
4. Ligar o Airbnb («Limited»), tirando o iCal no mesmo momento. O Vrbo fica para o fim.
5. Com tudo certo durante uma semana, o `channel-reconcile` passa a ler do Beds24. O leitor de emails fica como redundância.

## Ligação aos outros tickets
- **#3** (aviso errado à Leonor): o Beds24 manda cada reserva separada, com entrada e saída, o que acaba com os blocos juntos do iCal. Resolve a causa.
- **#5** (guia automático): passa a ter nome, pessoas e língua certos. O telefone do Booking continua manual, e o do Airbnb provavelmente passa a vir sozinho.

Fontes: beds24.com/en/pricing · api.beds24.com/v2/apiV2.yaml · wiki.beds24.com (Booking_Webhooks, Connect_Airbnb_Account, VRBO_Setup) · smoobu.com/en/pricing · docs.smoobu.com · smoobu.com/en/blog/booking-com-guest-phone-number-change · channex.io/pricing · ownerrez.com/blog/airbnb-bookings-no-longer-showing-guest-name-phone-and-email
