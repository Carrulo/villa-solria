// Remote MCP server: the Villa Solria voice assistant (docs/mcp-villa.md).
// Added in claude.ai as a custom connector; every request needs a bearer
// token from the OAuth flow in src/lib/mcp/oauth.ts. Stateless Streamable
// HTTP, so it runs as an ordinary serverless function.
//
// Phase 1 is read-only: nothing here writes to the database or sends a
// message.

import { createMcpHandler, withMcpAuth } from 'mcp-handler';
import { z } from 'zod';
import { createServerClient } from '@/lib/supabase-server';
import { ACCESS_TTL, ISSUER, RESOURCE, SCOPE, oauthConfigured, ownerUserId, tokenVersion, verify } from '@/lib/mcp/oauth';
import {
  toolDisponibilidade,
  toolHospede,
  toolLimpezas,
  toolPreco,
  toolReservas,
  toolWhatsappConversas,
  toolWhatsappLer,
} from '@/lib/mcp/villa-tools';

export const maxDuration = 60;

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const date = (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe(`${what}, AAAA-MM-DD`);

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const run = (fn: () => Promise<string>) => async () => {
  try {
    return text(await fn());
  } catch (e) {
    console.error('mcp tool error', e);
    return { ...text('Erro ao ler os dados da Villa. Tenta outra vez daqui a pouco.'), isError: true };
  }
};

const INSTRUCTIONS = `Assistente da Villa Solria, casa T3 de alojamento local em Cabanas de Tavira (lotação 6 + bebé), vendida no site villasolria.com e no Booking, Airbnb e VRBO. O dono (Bruno) usa isto muitas vezes por voz: responde em português de Portugal, curto e falado, sem tabelas nem listas longas.
Datas sempre em AAAA-MM-DD nas ferramentas; o fuso é Europe/Lisbon. As estadias são meio-abertas: a data de saída é a manhã em que a casa fica livre (saída até às 11h, entrada a partir das 16h).
Para "a casa está livre?" usa disponibilidade; para "quanto custa?" usa preco (é o preço do site; nas plataformas é mais caro). Para "quem vem?" usa reservas. O código da porta só se o Bruno o pedir explicitamente.
O WhatsApp aqui é o número da Villa (965 671 411), não o pessoal do Bruno. Estas ferramentas só lêem: não enviam mensagens nem alteram reservas.`;

const mcp = createMcpHandler(
  (server) => {
    server.registerTool(
      'reservas',
      {
        title: 'Reservas',
        description:
          'Lista as reservas (site, Booking, Airbnb, VRBO e directas), uma linha por estadia, com nome, datas, pessoas e canal. Sem argumentos: próximos 90 dias. Com nome: procura esse hóspede no último ano e nos próximos dois.',
        inputSchema: z.object({
          desde: date('Primeiro dia (por omissão hoje)').optional(),
          ate: date('Último dia, exclusivo (por omissão desde + 90 dias)').optional(),
          nome: z.string().max(80).optional().describe('Parte do nome do hóspede'),
        }),
        annotations: { title: 'Reservas', ...READ },
      },
      async (args) => run(() => toolReservas(createServerClient(), args))()
    );

    server.registerTool(
      'disponibilidade',
      {
        title: 'Disponibilidade',
        description:
          'Diz que períodos estão livres e ocupados entre duas datas, juntando as reservas do site e os calendários das plataformas (a mesma verificação que o site usa antes de aceitar uma reserva).',
        inputSchema: z.object({
          inicio: date('Primeira noite'),
          fim: date('Dia de saída / fim do intervalo, exclusivo'),
        }),
        annotations: { title: 'Disponibilidade', ...READ },
      },
      async (args) => run(() => toolDisponibilidade(createServerClient(), args))()
    );

    server.registerTool(
      'preco',
      {
        title: 'Preço',
        description:
          'Calcula o preço de uma estadia ao preço do site, com a mesma fórmula do checkout: noites pela época, desconto semanal/quinzenal/mensal, limpeza final, limpezas semanais opcionais e cão. Avisa se as datas estão ocupadas, fora do horizonte de venda ou contra as regras da época (ex.: sábado a sábado em Julho e Agosto).',
        inputSchema: z.object({
          inicio: date('Dia de entrada'),
          fim: date('Dia de saída'),
          pessoas: z.number().int().min(1).max(20).optional(),
          limpezas_semanais: z.number().int().min(0).max(20).optional().describe('Quantas limpezas semanais a meio da estadia (estadias longas)'),
          cao: z.boolean().optional().describe('Se traz cão'),
        }),
        annotations: { title: 'Preço', ...READ },
      },
      async (args) => run(() => toolPreco(createServerClient(), args))()
    );

    server.registerTool(
      'limpezas',
      {
        title: 'Limpezas',
        description:
          'Próximas limpezas da casa, dia a dia: troca (sai e entra gente no mesmo dia, limpar entre 11h e 16h), saída simples, ou limpeza semanal a meio de estadia.',
        inputSchema: z.object({
          dias: z.number().int().min(1).max(400).optional().describe('Quantos dias para a frente (por omissão 30)'),
        }),
        annotations: { title: 'Limpezas', ...READ },
      },
      async (args) => run(() => toolLimpezas(createServerClient(), args))()
    );

    server.registerTool(
      'hospede',
      {
        title: 'Hóspede',
        description:
          'Ficha de um hóspede pelo nome: datas, telefone, email, país, total pago e link do guia. O código da porta só vem se incluir_codigo_porta for true — só quando o Bruno o pedir.',
        inputSchema: z.object({
          nome: z.string().min(2).max(80),
          incluir_codigo_porta: z.boolean().optional(),
        }),
        annotations: { title: 'Hóspede', ...READ },
      },
      async (args) => run(() => toolHospede(createServerClient(), args))()
    );

    server.registerTool(
      'whatsapp_conversas',
      {
        title: 'Conversas de WhatsApp',
        description:
          'Conversas recentes no WhatsApp da Villa (965 671 411), da mais recente: com quem, quantas mensagens e a última. Só tem mensagens desde que o registo foi ligado no Mac mini.',
        inputSchema: z.object({
          dias: z.number().int().min(1).max(365).optional().describe('Últimos N dias (por omissão 14)'),
        }),
        annotations: { title: 'Conversas de WhatsApp', ...READ },
      },
      async (args) => run(() => toolWhatsappConversas(createServerClient(), args))()
    );

    server.registerTool(
      'whatsapp_ler',
      {
        title: 'Ler conversa de WhatsApp',
        description:
          'Lê as últimas mensagens de uma conversa no WhatsApp da Villa. Aceita um número (com ou sem +351) ou o nome de um hóspede (usa o telefone da reserva).',
        inputSchema: z.object({
          contacto: z.string().min(2).max(80).describe('Número de telefone ou nome'),
          limite: z.number().int().min(1).max(100).optional().describe('Quantas mensagens (por omissão 20)'),
        }),
        annotations: { title: 'Ler conversa de WhatsApp', ...READ },
      },
      async (args) => run(() => toolWhatsappLer(createServerClient(), args))()
    );
  },
  {
    serverInfo: { name: 'villa-solria', version: '1.0.0' },
    instructions: INSTRUCTIONS,
  }
);

// The kill switch is read at most once a minute per instance.
let versionCache: { ver: number; at: number } | null = null;
async function currentVersion(): Promise<number> {
  if (versionCache && Date.now() - versionCache.at < 60_000) return versionCache.ver;
  const ver = await tokenVersion(createServerClient());
  versionCache = { ver, at: Date.now() };
  return ver;
}

const handler = withMcpAuth(
  mcp,
  async (_req, bearer) => {
    if (!oauthConfigured() || !bearer) return undefined;
    const t = verify<{ sub: string; ver: number; aud: string; exp: number }>('access', bearer);
    if (!t || t.aud !== RESOURCE || t.sub !== ownerUserId()) return undefined;
    if (t.ver !== (await currentVersion())) return undefined;
    return { token: bearer, clientId: 'claude', scopes: [SCOPE], expiresAt: t.exp ?? Math.floor(Date.now() / 1000) + ACCESS_TTL };
  },
  { required: true, resourceUrl: ISSUER, resourceMetadataPath: '/.well-known/oauth-protected-resource/api/mcp' }
);

export { handler as GET, handler as POST, handler as DELETE };
