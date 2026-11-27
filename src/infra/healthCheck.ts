import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { TelegramService } from "./telegramClient";
import { MAX_LIMIT, MessageSearcher } from "../application/searchMessages";

const SEARCH_TIMEOUT_MS = Number(process.env.SEARCH_TIMEOUT_MS) || 60_000;

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function tokenOk(header: string | undefined, expected: string): boolean {
  const got = Buffer.from((header ?? "").replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(expected);
  return got.length === want.length && timingSafeEqual(got, want);
}

export class HealthCheckServer {
  private searcher: MessageSearcher;

  constructor(
    private telegramService: TelegramService,
    private port: number = 3000,
    private searchToken: string = ""
  ) {
    this.searcher = new MessageSearcher(() => telegramService.getClient());
  }

  /**
   * GET /search?q=texto&chat=@canal,Outro Canal&limit=100&since=2025-11-01
   * Authorization: Bearer $SEARCH_TOKEN. Sem SEARCH_TOKEN configurado a rota fica desligada.
   */
  private async handleSearch(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    if (!this.searchToken) return json(res, 404, { error: "search disabled" });
    if (!tokenOk(req.headers.authorization, this.searchToken)) {
      return json(res, 401, { error: "unauthorized" });
    }
    if (!this.telegramService.isConnected()) {
      return json(res, 503, { error: "telegram disconnected" });
    }

    const q = (url.searchParams.get("q") ?? "").trim();
    if (!q) return json(res, 400, { error: "q is required" });

    const chats = url.searchParams
      .getAll("chat")
      .flatMap((c) => c.split(","))
      .map((c) => c.trim())
      .filter(Boolean);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 100, 1), MAX_LIMIT);
    const sinceRaw = url.searchParams.get("since");
    const since = sinceRaw ? new Date(sinceRaw) : undefined;
    if (since && isNaN(since.getTime())) return json(res, 400, { error: "invalid since" });

    const started = Date.now();
    try {
      const out = await Promise.race([
        this.searcher.search({ q, chats, limit, since }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`timeout after ${SEARCH_TIMEOUT_MS}ms`)), SEARCH_TIMEOUT_MS)
        ),
      ]);
      console.log(
        `🔎 [search] q="${q}" chats=${chats.length || "global"} -> ${out.results.length} em ${Date.now() - started}ms`
      );
      json(res, 200, { q, count: out.results.length, errors: out.errors, results: out.results });
    } catch (err: any) {
      console.error("⚠️ [search] erro:", err);
      json(res, 504, { error: err?.message ?? String(err) });
    }
  }

  start() {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");

      if (url.pathname === "/health") {
        const isConnected = this.telegramService.isConnected();
        if (isConnected) {
          json(res, 200, { status: "OK", telegram: "connected" });
        } else {
          json(res, 503, { status: "ERROR", telegram: "disconnected" });
        }
      } else if (url.pathname === "/search" && req.method === "GET") {
        this.handleSearch(req, res, url).catch((err) => json(res, 500, { error: String(err) }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    server.listen(this.port, () => {
      console.log(`🏥 Health check server running on port ${this.port}`);
      console.log(`🔎 Search endpoint: ${this.searchToken ? "✅ enabled (GET /search)" : "❌ disabled (SEARCH_TOKEN unset)"}`);
    });
  }
}
