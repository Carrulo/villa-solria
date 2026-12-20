# Assistente de voz da Villa Solria (servidor MCP remoto)

Conector personalizado do claude.ai para gerir a casa a falar: reservas, disponibilidade, preços, limpezas, hóspedes e o WhatsApp da Villa. Montado a 2026-11-29.

## Como está feito

- **Endpoint**: `https://villasolria.com/api/mcp`. Usa Streamable HTTP sem estado (`mcp-handler` 2.4 + `@modelcontextprotocol/server` 2.4) e corre como função normal da Vercel. Ficheiro: `src/app/api/mcp/route.ts`.
- **Ferramentas** (`src/lib/mcp/villa-tools.ts`): devolvem texto curto, para ser lido em voz alta. Todas reutilizam as respostas do próprio site:
  - `reservas`: junta `bookings` + tarefas do iCal sem ficha + `channel_reservations` (emails), uma linha por estadia. Sobreposição conta como a mesma estadia.
  - `disponibilidade`: `listOccupiedRanges()` em `src/lib/availability.ts`, com as mesmas fontes e estados que `findAvailabilityConflict()`.
  - `preco`: `priceStay()` em `src/lib/pricing.ts`. É a fórmula que o `/api/booking` usa para cobrar (foi extraída de lá a 29 Nov, sem mudar o comportamento).
  - `limpezas`: `loadCleaningSchedule()` mais as limpezas a meio da estadia.
  - `hospede`: ficha, telefone, link do guia (`src/lib/guide-url.ts`). O código da porta só sai com `incluir_codigo_porta: true`.
  - `whatsapp_conversas` / `whatsapp_ler`: tabela `whatsapp_messages` (migração 035).
- **Limite conhecido**: o feed iCal do Booking deixa de exportar uma estadia quando ela começa (ver CLAUDE.md). Uma estadia do Booking sem ficha em `bookings` pode aparecer como livre a partir do dia de entrada. Nesse caso, `disponibilidade` dá a mesma resposta que o site daria.
- **Fase 1 só lê.** Nenhuma ferramenta escreve na base de dados nem envia mensagens.

## Autenticação (OAuth 2.1, `src/lib/mcp/oauth.ts`)

Numa conta pessoal, o claude.ai não deixa pôr um cabeçalho fixo. Por isso o acesso funciona por OAuth:

1. O claude.ai regista-se sozinho em `/api/mcp/oauth/register` (DCR). O `client_id` é a lista assinada dos endereços de retorno. Só são aceites `https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`, o da Muse (`https://agent.meta.ai/api/hatch/oauth/callback`, acrescentado a 20/12/2026 a pedido do Bruno) e endereços loopback (`localhost` / `127.0.0.1`, para o Claude Code e o MCP Inspector).
2. `/api/mcp/oauth/authorize` reencaminha para **`/mcp/autorizar`**. Essa página fica fora de `/admin` para o login não perder os parâmetros. Tem o seu próprio formulário de login.
3. O botão **Autorizar** chama `/api/mcp/oauth/approve`. Há duas fechaduras:
   - **Conta**: só a conta Supabase em `MCP_OWNER_USER_ID`, e nenhuma outra, mesmo com sessão iniciada. O signup do Supabase ainda está aberto.
   - **Código no Telegram** (pedido do Bruno a 29 Nov, "como nos mails", o mesmo padrão dos convites do `mail-mcp`/`cofre-mcp`): chega ao Telegram da Villa um código `VS-XXXX-XXXX` e o código OAuth só é emitido quando esse código é escrito na página.
     - Vale 5 min, serve uma vez, e 3 erros queimam-no. Só se guarda o hash (HMAC com `MCP_OAUTH_SECRET`), na tabela `mcp_oauth_challenges` (migração 036).
     - Está preso ao PKCE do pedido que o gerou, por isso não serve para outro pedido. No máximo 5 códigos por cada 15 min.
     - A mensagem com o código não é copiada para o WhatsApp e, se falhar, o texto não fica nas notificações do admin (`sendTelegramNotification(msg, { secret: true })`).
     - Cada ligação bem sucedida manda "✅ Claude ligado à Villa Solria" com a hora e o IP.
     - Se o Telegram falhar, não há maneira de ligar: é de propósito.
4. `/api/mcp/oauth/token` troca o código por tokens e exige PKCE S256. O access token dura 1 h e o refresh token 90 dias, roda a cada uso e só vale uma vez (tabela `mcp_oauth_used`).
- Metadados: `/.well-known/oauth-authorization-server` e `/.well-known/oauth-protected-resource[/api/mcp]`.
- Os tokens são blobs assinados com HMAC (`MCP_OAUTH_SECRET`). Sem as variáveis de ambiente nada é emitido nem aceite (falha fechado).
- **Cortar o acesso a tudo**: subir `settings.mcp_token_version` (por exemplo de 1 para 2). Em ≤1 min todos os tokens deixam de valer e o Claude pede nova autorização.
- Variáveis na Vercel (Production): `MCP_OAUTH_SECRET` (≥32 caracteres, aleatório), `MCP_OWNER_USER_ID` (id do utilizador admin no Supabase Auth). `MCP_PUBLIC_ORIGIN` só se usa em testes locais (`http://localhost:3000`). Por omissão é `https://villasolria.com`.

## WhatsApp: registo de mensagens

- O Mac mini (`scripts/mac-mini/index.mjs`, cópia de `~/villa-solria-whatsapp/index.mjs`) grava em `whatsapp_messages` tudo o que o número da Villa (965 671 411) envia e recebe. Ignora grupos, difusões, estados e canais.
- O papel `wa_sender` só pode fazer INSERT nesta tabela; não consegue ler o registo. ⚠️ Usar `on conflict do nothing` **sem** alvo: `on conflict (jid, wa_id)` exige SELECT e dá *permission denied*.
- Contactos com LID (número escondido): o telefone é resolvido por `remoteJidAlt` ou pelo `lidMapping` do Baileys. Quando não dá, fica só o `jid`.
- **Só a partir do momento em que foi ligado.** Não há histórico. As conversas no WhatsApp pessoal do Bruno não aparecem.

## Adicionar no claude.ai (passo a passo)

**É só para o Bruno.** Não pode ficar disponível à equipa Kontrolsat. O URL não se partilha no cofre, no CLAUDE.md da Kontrolsat nem em chats da equipa.

**Que conta usar:**
- **Conta pessoal (Free/Pro/Max), recomendado.** Só aí existe "Adicionar conector personalizado" nas definições pessoais, e o conector fica só nessa conta.
- **Conta Team da Kontrolsat.** No Team os membros não podem adicionar conectores personalizados. Só o Owner os adiciona, em Organization settings → Connectors, e o conector **aparece na lista de toda a equipa**: o nome, e possivelmente o URL. Cada membro liga-se com o seu próprio OAuth. Os dados continuam protegidos: a página `/mcp/autorizar` exige o login do admin do site, e a aprovação e os tokens só são aceites para a conta em `MCP_OWNER_USER_ID`. Um colega que carregue em "Connect" fica parado no login. Se tivesse a palavra-passe do admin, ficava parado no código do Telegram, que só chega ao Bruno. Mesmo assim, o conector fica à vista de todos. Com o código do Telegram, o Bruno aceita este caminho (29 Nov).

Com conta pessoal:
1. No computador, abrir claude.ai → **Definições → Conectores** → **Adicionar conector personalizado**.
2. Nome `Villa Solria`, URL `https://villasolria.com/api/mcp`. Deixar a autenticação em automático (OAuth, sem client id).
3. Abre-se uma janela em villasolria.com/mcp/autorizar. Entrar com o email e a palavra-passe do admin → **Autorizar** → escrever o código `VS-…` que chega ao Telegram → **Confirmar**.
4. Numa conversa nova, ligar o conector no menu de ferramentas e testar por escrito: "quem vem esta semana à Villa?"
5. No telemóvel, entrar com a **mesma conta**. O conector aparece sozinho; ligá-lo na conversa e usar o botão de voz. Exemplos:
   - "A casa está livre de 10 a 17 de janeiro?"
   - "Quanto custa de 4 de janeiro a 3 de março para duas pessoas?"
   - "Que limpezas há nas próximas duas semanas?"
   - "Qual é o telefone da Erzsébet?"
   - "Houve mensagens no WhatsApp da Villa hoje?"

Na primeira vez que usa uma ferramenta, o Claude pode pedir permissão. **Em chamada de voz esse pedido não se consegue aceitar e a ferramenta fica recusada** (aconteceu a 30 Nov com `bloquear_datas`: a casa ficou aberta com limpeza por fazer). Por isso, antes de usar por voz: claude.ai → Definições → Conectores → Villa Solria → pôr **"Permitir sempre"** em todas as ferramentas, incluindo as de escrita. É seguro porque as de escrita têm o código de confirmação em dois passos do próprio servidor. `bloquear_datas`/`desbloquear_datas` deixaram de ser marcadas `destructiveHint` (são reversíveis). Se uma ferramenta for recusada, as instruções mandam o assistente dizê-lo logo e abrir ticket urgente.

## Testar sem o claude.ai

- `node scripts/mcp-e2e.mjs http://localhost:3000 .env.local '[["reservas",{}]]'` — o script testa metadados, 401, DCR, recusa de redirect alheio, PKCE, reuso de código e de refresh, token de outro utilizador, `initialize`/`tools/list` e cada ferramenta. Assina o código de autorização com o segredo local, como se fosse a aprovação. Em `.env.local` do worktree: chaves do Supabase + `MCP_*`.
- MCP Inspector: `npx @modelcontextprotocol/inspector`. Escolher Streamable HTTP, URL `http://localhost:3000/api/mcp`, e fazer o fluxo OAuth com o callback `http://localhost:6274/oauth/callback`.

## Fase 2 (escrita) — `src/lib/mcp/write-tools.ts` (29 Nov, sim do Bruno)

Cada escrita é feita em **dois passos**:
1. A primeira chamada não muda nada. Devolve um resumo e um código `confirmacao`, que é a assinatura HMAC dos argumentos exactos, válida 10 min e de uso único (`mcp_oauth_used`, prefixo `confirm-<ferramenta>:`).
2. O Claude lê o resumo, espera pelo sim e chama outra vez com os mesmos dados e esse código.

Recusas: texto ou datas diferentes, código expirado ou repetido. Cada escrita confirmada manda uma linha "🤖 Assistente de voz" para o Telegram, que não vai para o WhatsApp.

| Ferramenta | O que faz | Limites |
|---|---|---|
| `whatsapp_enviar` | Insere em `whatsapp_outbox`; o Mac mini envia do 965 671 411 | Só para o Bruno (`notify_owner_whatsapp`), a empregada (`cleaner_phone`), quem **escreveu à Villa nos últimos 7 dias**, ou um **hóspede com reserva confirmada a começar nos próximos 60 dias** (o telefone da ficha). Máximo 20 por dia, somando os guias. Protege o número contra bloqueio, porque o Baileys não é oficial |
| `definir_codigo_porta` | Grava `bookings.door_code`. Se a estadia só existir no iCal, cria a ficha como o admin faz em "Reserva importada do calendário" (`createManualBooking` + `link_external`, preço 0) | Identifica a estadia por nome, referência ou só pela data de entrada |
| `enviar_guia` | A mensagem do "Partilhar guia" do admin (`src/lib/guide-message.ts`, partilhada), na língua da ficha, com o link e o código → `whatsapp_outbox` | Telefone da ficha ou dado na hora (fica gravado). Conta para o limite diário |
| `criar_reserva` | `createManualBooking()` (`src/lib/manual-booking.ts`, a mesma da rota do admin): reserva `manual` confirmada e paga, limpeza de saída, guia, email ao hóspede se houver email | Recusa datas ocupadas. Estadias das plataformas sem ficha convertem-se no admin |
| `bloquear_datas` | Linhas `blocked_dates` com `source='manual'` | Só noites livres, no máximo 120 |
| `desbloquear_datas` | Apaga só `source='manual'` | Não mexe em reservas nem nos feeds das plataformas |

**Cópia para o WhatsApp do Bruno** (migração 038, pedido de 29 Nov: "se der erro eu mando do meu também"): as mensagens a hóspedes (`whatsapp_enviar` para quem não é o Bruno nem a empregada, e `enviar_guia`) entram na fila com `copy_owner_label`. Um trigger em `whatsapp_outbox` reage quando o Mac mini muda o estado:
- `sent` → manda para `settings.notify_owner_whatsapp` "📤 Enviado a <nome> (+n):" com o texto exacto;
- `failed` (5 tentativas, ou expirou ao fim de 12 h) → "❌ Não foi possível enviar a <nome> (+n) — reenvia do teu:" com o texto, para copiar.

Vai sempre pelo WhatsApp e nunca pelo Telegram. ⚠️ Testar só dentro de `begin … rollback`: uma linha `pending` na fila sai do Mac mini em ~10 s. A 29 Nov, um teste fora de transacção enviou "Hi test" a um número inventado.

**Bloqueios chegam às plataformas**: desde a fase 2, `/api/ical/villa-solria.ics` e `/api/ical/export` exportam também os bloqueios manuais (`manualBlockRanges()` em `availability.ts`, `UID:manual-<data>`). Antes só exportavam `bookings`, por isso um bloqueio fechava só o site. O sync do iCal só apaga linhas da fonte de cada canal, e os bloqueios manuais ficam.

Testado a 29 Nov contra produção:
- Número que não escreveu → recusado.
- Texto trocado e repetição → recusados.
- Envio ao Bruno → `sent`.
- Resumo de reserva (Yaroslav, 1 Jan-26 Mar, 5 040 €) e conflito com Celia recusado.
- Bloqueio de 10 a 12 Nov 2027 → apareceu no feed → desbloqueado.

## Tickets da Villa (migração 037, 29 Nov)

- A tabela `villa_tickets` guarda problemas, melhorias e upgrades da casa, do site ou da operação. Tem prioridade, estado (`aberto`, `em_curso`, `feito`, `descartado`) e origem (`voz`, `admin`, `claude`), e as notas vão sendo acrescentadas com data.
- Página **/admin/tickets**: chega-se pelo menu Operações → Tickets e usa a API `/api/tickets` com `requireAdmin`.
- Ferramentas de voz: `ticket_criar` (sem confirmação), `tickets_listar` e `ticket_actualizar`. A lógica está em `src/lib/tickets.ts`.
- **Desenvolvimento**: uma sessão do Claude Code lê os tickets abertos (`select * from villa_tickets where status in ('aberto','em_curso')`), trata-os e marca-os como `feito` com uma nota. Não há nada automático.

## Tickets #1 e #2 (29 Nov)

**#1 — reservas de teste e `apagar_reserva`**
- `bookings.is_test` (migração 039). Uma reserva de teste (`criar_reserva` com `teste: true`):
  - não cria limpeza, por isso nunca chega às listas da Leonor;
  - não gera aviso "Nova reserva", porque o trigger `notify_new_booking` a ignora;
  - fica fora dos feeds iCal (`villa-solria.ics` e `export`), ou seja, não fecha datas no Booking, Airbnb nem VRBO, só no site;
  - fica fora das contas (`/admin` e `/api/payments/stats`).
- `apagar_reserva`: só apaga reservas com `source='manual'`, sejam directas ou de teste. As do Booking/Airbnb/VRBO cancelam-se na plataforma e as do site (pagas por cartão) no admin, com reembolso. Funciona em dois passos com confirmação e só com o sim expresso do Bruno.
- Usa `deleteBookingCascade()` (`src/lib/delete-booking.ts`), a mesma função do botão apagar do admin. Remove a limpeza, as limpezas semanais (`Ref: <referência>`), as `blocked_dates` do site e a própria reserva. O guia deixa de abrir e as plataformas reabrem as datas na leitura seguinte do feed.

**#2 — `enviar_email`**
- `src/lib/villa-email.ts` usa a mesma conta Resend e o mesmo remetente das confirmações (`settings.resend_api_key` / `email_from_address` = `reservas@villasolria.com`).
- DNS verificado a 29 Nov:
  - DKIM `resend._domainkey` ✓;
  - SPF `send.villasolria.com` (amazonses) ✓;
  - DMARC `p=none` (passa pelo alinhamento do DKIM);
  - MX do domínio principal na Cloudflare Email Routing, que reencaminha para o Bruno.
- `reply_to` = o endereço da Villa, por isso as respostas chegam ao Bruno pelo reencaminhamento. A cópia oculta vai para `notify_owner_email` (carrulo@msn.com); o endereço pessoal nunca fica visível ao destinatário.
- Responder no mesmo fio: passar o Message-ID original em `responder_a`, que gera os cabeçalhos `In-Reply-To` e `References`, e começar o assunto por "Re:".
- Limite de 20 por dia; dois passos com confirmação; aviso no Telegram.
- Teste a 29 Nov: email para carrulo@msn.com → Resend `delivered`. Falta confirmar que chegou à caixa de entrada (e não ao lixo) e que uma resposta a ele volta ao Bruno.
