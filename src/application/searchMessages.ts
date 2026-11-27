import { Api, TelegramClient } from "telegram";

export interface SearchParams {
  /** Texto a buscar (busca do próprio Telegram, server-side). */
  q: string;
  /** Chats onde buscar: @username, id numérico ou parte do título. Vazio = busca global. */
  chats: string[];
  /** Máximo de resultados por chat (ou no total, na busca global). */
  limit: number;
  /** Só mensagens a partir desta data. */
  since?: Date;
}

export interface SearchResult {
  chat: string;
  chatId: string;
  id: number;
  date: string;
  text: string;
  link: string | null;
}

export const MAX_LIMIT = 1000;

function chatTitle(entity: any): string {
  return entity?.title ?? [entity?.firstName, entity?.lastName].filter(Boolean).join(" ") ?? "";
}

function messageLink(entity: any, id: number): string | null {
  if (entity?.username) return `https://t.me/${entity.username}/${id}`;
  if (entity instanceof Api.Channel) return `https://t.me/c/${entity.id.toString()}/${id}`;
  return null;
}

export class MessageSearcher {
  private dialogsCache?: { at: number; items: any[] };

  constructor(private getClient: () => TelegramClient) {}

  /** Resolve @username, id ou trecho do título para a entidade do chat. */
  private async resolveChat(ref: string): Promise<any> {
    const client = this.getClient();
    const clean = ref.trim().replace(/^@/, "");
    const isId = /^-?\d+$/.test(clean);

    // Username público: resolve direto (strings no gramjs são tratadas como username).
    if (!isId && /^[a-zA-Z]\w{3,}$/.test(clean)) {
      try {
        return await client.getEntity(clean);
      } catch {
        /* cai para a busca por título */
      }
    }

    if (!this.dialogsCache || Date.now() - this.dialogsCache.at > 10 * 60_000) {
      const dialogs = await client.getDialogs({ limit: 1000 });
      this.dialogsCache = { at: Date.now(), items: [...dialogs] };
    }
    const needle = clean.toLowerCase();
    const found = this.dialogsCache.items.find((d) =>
      isId
        ? d.id?.toString() === clean
        : (d.title || d.name || "").toLowerCase().includes(needle)
    );
    if (!found) throw new Error(`chat não encontrado: ${ref}`);
    return found.entity;
  }

  private toResult(m: Api.Message, entity: any): SearchResult {
    return {
      chat: chatTitle(entity),
      chatId: m.chatId?.toString() ?? entity?.id?.toString() ?? "",
      id: m.id,
      date: new Date(m.date * 1000).toISOString(),
      text: m.message ?? "",
      link: messageLink(entity, m.id),
    };
  }

  private async collect(
    entity: any,
    p: SearchParams,
    out: SearchResult[],
    entityOf?: (m: Api.Message) => Promise<any>
  ): Promise<void> {
    const client = this.getClient();
    const sinceTs = p.since ? Math.floor(p.since.getTime() / 1000) : 0;
    let n = 0;
    for await (const m of client.iterMessages(entity, { search: p.q, limit: p.limit })) {
      if (!(m instanceof Api.Message)) continue;
      // Resultados vêm do mais novo para o mais antigo: passou da data, acabou.
      if (sinceTs && m.date < sinceTs) break;
      const ent = entity ?? (entityOf ? await entityOf(m) : undefined);
      out.push(this.toResult(m, ent));
      if (++n >= p.limit) break;
    }
  }

  async search(p: SearchParams): Promise<{ results: SearchResult[]; errors: string[] }> {
    const results: SearchResult[] = [];
    const errors: string[] = [];

    if (p.chats.length === 0) {
      const cache = new Map<string, any>();
      await this.collect(undefined, p, results, async (m) => {
        const key = m.chatId?.toString() ?? "";
        if (!cache.has(key)) cache.set(key, await m.getChat().catch(() => undefined));
        return cache.get(key);
      });
    } else {
      for (const ref of p.chats) {
        try {
          const entity = await this.resolveChat(ref);
          await this.collect(entity, p, results);
        } catch (err: any) {
          errors.push(`${ref}: ${err?.message ?? err}`);
        }
      }
    }

    results.sort((a, b) => b.date.localeCompare(a.date));
    return { results, errors };
  }
}
