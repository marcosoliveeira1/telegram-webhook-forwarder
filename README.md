# telegram-webhook-forwarder 📨

A lightweight, extensible TypeScript service that forwards Telegram messages to multiple publishers. Listen to incoming Telegram messages and forward them to a webhook, a RabbitMQ queue, or a Kafka/Redpanda topic — or any custom destination.

## Features

- 🔄 Message forwarding via polling (reliable, independent of unstable push updates)
- 📸 Support for text and image messages
- 🔌 Extensible publisher architecture (webhook, RabbitMQ, Kafka/Redpanda)
- 🏥 Health check endpoint (`GET /health`)
- 🔐 Secure session-based authentication
- 🐳 Docker-ready deployment (ARM64, multi-stage build)
- 🚀 Auto-deploy to Coolify via GitHub Actions
- 📦 Built with GramJS (Telegram client library)

## Architecture

The project follows a **ports and adapters** architecture, making it easy to add new message destinations:

```
telegram-webhook-forwarder/
├── src/
│   ├── main.ts                    # Application entry point
│   ├── ports/
│   │   └── MessagePublisher.ts    # Publisher interface
│   ├── adapters/
│   │   ├── WebhookPublisher.ts    # HTTP POST implementation
│   │   ├── RabbitMQPublisher.ts   # AMQP queue implementation
│   │   └── KafkaPublisher.ts      # Kafka/Redpanda topic implementation
│   ├── application/
│   │   └── handleMessage.ts       # Message processing logic
│   └── infra/
│       ├── telegramClient.ts      # Telegram client + polling
│       └── healthCheck.ts         # HTTP health check server
├── Dockerfile                     # Multi-stage build (ARM64)
├── docker-compose.yml
├── .github/workflows/             # CI: build, push, deploy
├── package.json
├── tsconfig.json
└── .env
```

### How forwarding works

Push updates from Telegram servers are unreliable for some accounts/DCs (known GramJS issues), so instead of waiting for the server to push, the service **polls** all dialogs every `POLL_INTERVAL_MS` (default 5s) and forwards only messages newer than the last seen id per chat (dedupe by message id).

## Prerequisites

- Node.js 22+ (or Docker)
- Telegram API credentials (API ID and API Hash)
- At least one destination: webhook endpoint, RabbitMQ, or Kafka/Redpanda (all optional individually)

## Getting Started

### 1. Obtain Telegram API Credentials

1. Visit [my.telegram.org](https://my.telegram.org)
2. Log in with your phone number
3. Go to "API development tools"
4. Create a new application to get your `API_ID` and `API_HASH`

### 2. Setup

Clone the repository and install dependencies:

```bash
npm install
```

Copy the environment template:

```bash
cp .env.example .env
```

Edit `.env` with your credentials:

```env
API_ID=your_api_id
API_HASH=your_api_hash
TELEGRAM_SESSION=
WEBHOOK_URL=https://your-webhook-endpoint.com/webhook
RABBITMQ_URL=amqp://user:pass@host:5672
RABBITMQ_QUEUE=telegram-messages
KAFKA_BROKERS=redpanda:9092
KAFKA_TOPIC=telegram-messages
```

### 3. First Run (Generate Session)

On first run, you'll need to authenticate and generate a session string:

```bash
PRINT_SESSION=true npm run dev
```

Follow the prompts to:
1. Enter your phone number
2. Enter the verification code sent to Telegram
3. Enter your 2FA password (if enabled)

With `PRINT_SESSION=true` the service prints the session string (it is never logged otherwise). **Copy this string** and add it to your `.env` file:

```env
TELEGRAM_SESSION=your_session_string_here
```

### 4. Run the Service

**Development mode:**
```bash
npm run dev
```

**Production mode:**
```bash
npm run build
npm start
```

**Docker:**
```bash
docker build -t telegram-webhook-forwarder .
docker run -d --env-file .env telegram-webhook-forwarder
```

**Docker Compose:**
```bash
docker compose up -d --build
```

## Publishers

All publishers implement the `MessagePublisher` interface and receive the same JSON payload. Each one is **optional**: if its configuration is empty, it logs a warning and skips sending — the app runs fine with any combination (even a single publisher).

| Publisher | Env | Behavior |
|-----------|-----|----------|
| `WebhookPublisher` | `WEBHOOK_URL` | `POST` JSON to the URL. Skipped if empty. |
| `RabbitMQPublisher` | `RABBITMQ_URL`, `RABBITMQ_QUEUE` (default `telegram-messages`) | Publishes JSON to a durable queue (`persistent: true`). Auto-reconnects on failure. |
| `KafkaPublisher` | `KAFKA_BROKERS`, `KAFKA_TOPIC`, `KAFKA_CLIENT_ID`, `KAFKA_SSL`, `KAFKA_SASL_*` | Sends JSON to the topic, keyed by `chatId`. Compatible with Apache Kafka and Redpanda. Supports SASL (`plain`, `scram-sha-256`, `scram-sha-512`) + SSL. |

To use only RabbitMQ, for example, just leave `WEBHOOK_URL` and `KAFKA_BROKERS`/`KAFKA_TOPIC` empty.

In n8n, consume with a **RabbitMQ Trigger** node (queue `telegram-messages`) or a **Kafka Trigger** node (topic `telegram-messages`).

## Extending with Custom Publishers

The system is designed to be extensible. You can easily add new publishers by implementing the `MessagePublisher` interface:

### Example: Creating a Console Logger Publisher

```typescript
// src/adapters/ConsolePublisher.ts
import { MessagePublisher } from "../ports/MessagePublisher";

export class ConsolePublisher implements MessagePublisher {
  async publish(data: any): Promise<void> {
    console.log("📝 [ConsolePublisher] Message received:", {
      text: data.text,
      chatId: data.chatId,
      timestamp: new Date(data.timestamp * 1000).toISOString()
    });
  }
}
```

### Example: Creating a Google Sheets Publisher

```typescript
// src/adapters/SheetsPublisher.ts
import { MessagePublisher } from "../ports/MessagePublisher";
import { google } from "googleapis";

export class SheetsPublisher implements MessagePublisher {
  private sheets;
  
  constructor(private spreadsheetId: string) {
    const auth = new google.auth.GoogleAuth({
      keyFile: "./credentials.json",
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    this.sheets = google.sheets({ version: "v4", auth });
  }

  async publish(data: any): Promise<void> {
    await this.sheets.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: "Messages!A:D",
      valueInputOption: "RAW",
      requestBody: {
        values: [[
          new Date(data.timestamp * 1000).toISOString(),
          data.chatId,
          data.text,
          data.image ? "Has image" : "No image"
        ]]
      }
    });
    console.log("✅ [SheetsPublisher] Message saved to spreadsheet");
  }
}
```

### Adding Publishers to Your Application

Edit `src/main.ts`:

```typescript
import { WebhookPublisher } from "./adapters/WebhookPublisher";
import { ConsolePublisher } from "./adapters/ConsolePublisher";
import { SheetsPublisher } from "./adapters/SheetsPublisher";

// Configure multiple publishers
const publishers = [
  new WebhookPublisher(webhookUrl),
  new ConsolePublisher(),
  new SheetsPublisher(process.env.SPREADSHEET_ID!)
];

const handler = new MessageHandler(publishers);
```

### Publisher Behavior

- Messages are sent to **all publishers in parallel** using `Promise.allSettled`
- If one publisher fails, others will still receive the message
- Failed publishers are logged but don't stop the process
- Success/failure stats are logged for each message

## Message Format

Messages are forwarded to publishers as JSON:

```json
{
  "type": "message",
  "text": "Hello world",
  "image": {
    "id": "5470158841234567890",
    "accessHash": "1234567890123456789"
  },
  "timestamp": 1698765432,
  "chatId": "1234567890",
  "isReply": false,
  "photo": { /* full photo object */ }
}
```

## Configuration

| Variable | Description | Required |
|----------|-------------|----------|
| `API_ID` | Telegram API ID from my.telegram.org | ✅ |
| `API_HASH` | Telegram API Hash from my.telegram.org | ✅ |
| `TELEGRAM_SESSION` | Session string (generated on first login) | ✅ |
| `WEBHOOK_URL` | Webhook endpoint URL | ⚠️ Optional* |
| `RABBITMQ_URL` | AMQP URL, e.g. `amqp://user:pass@host:5672` | ⚠️ Optional* |
| `RABBITMQ_QUEUE` | Queue name (default `telegram-messages`) | ⚠️ Optional |
| `KAFKA_BROKERS` | Comma-separated brokers, e.g. `redpanda:9092` | ⚠️ Optional* |
| `KAFKA_TOPIC` | Topic name, e.g. `telegram-messages` | ⚠️ Optional* |
| `KAFKA_CLIENT_ID` | Kafka client id (default `telegram-forwarder`) | ⚠️ Optional |
| `KAFKA_SSL` | `true`/`false` (default `false`) | ⚠️ Optional |
| `KAFKA_SASL_USERNAME` | SASL username (empty = no auth) | ⚠️ Optional |
| `KAFKA_SASL_PASSWORD` | SASL password | ⚠️ Optional |
| `KAFKA_SASL_MECHANISM` | `plain`, `scram-sha-256` (default) or `scram-sha-512` | ⚠️ Optional |
| `PORT` | Health check server port (default `3000`) | ⚠️ Optional |
| `POLL_INTERVAL_MS` | Polling interval in ms (default `5000`) | ⚠️ Optional |
| `PRINT_SESSION` | `true` prints the session string after login (first run only; default off) | ⚠️ Optional |
| `SEARCH_TOKEN` | Bearer token for `GET /search` (empty = route disabled) | ⚠️ Optional |
| `SEARCH_TIMEOUT_MS` | Max time per search request (default `60000`) | ⚠️ Optional |

*Each publisher is skipped when its own URL/brokers/topic is empty.

## Health Check

`GET /health` on `PORT` (default 3000) returns `200 { status: "OK" }` when the Telegram client is connected, `503` otherwise. Used by the `docker-compose.yml` healthcheck.

## Message search

`GET /search` on the same port searches the history of the account's chats through the already connected client (same process and connection, so no second session). Enabled only when `SEARCH_TOKEN` is set. Keep the port on an internal network: the route reads the account's messages.

```bash
curl -H "Authorization: Bearer $SEARCH_TOKEN" \
  "http://telegram-forwarder:3000/search?q=bambu%20lab%20a1&chat=zFinnY,Ofertas%20Gamer&limit=500&since=2025-11-01"
```

| Param | Description |
|-------|-------------|
| `q` | Text to search (required; Telegram's server-side search) |
| `chat` | `@username`, numeric id or part of the title. Comma-separated or repeated. Omitted = global search across all joined chats |
| `limit` | Max results per chat (global: in total). Default `100`, max `1000` |
| `since` | Only messages on or after this date (ISO, e.g. `2025-11-01`) |

Response: `{ q, count, errors, results: [{ chat, chatId, id, date, text, link }] }`, newest first. `link` is `https://t.me/<username>/<id>` (or `t.me/c/...` for private channels). Chats that fail to resolve go to `errors` without failing the request.

## Deploy (CI + Coolify)

Push to `main` triggers `.github/workflows/build-and-push.yml`:

1. Build (ARM64 only, native `ubuntu-24.04-arm` runner) and push to `ghcr.io/<owner>/telegram-webhook-forwarder:latest`
2. `POST` to the `COOLIFY_WEBHOOK` (Bearer `COOLIFY_TOKEN`) to redeploy
3. A daily `daily-restart.yml` cron restarts the app at 05:00 BRT

Required GitHub secrets: `COOLIFY_WEBHOOK`, `COOLIFY_TOKEN`. Configure the app env vars (`API_ID`, `TELEGRAM_SESSION`, publishers…) directly in Coolify.

## Security Notes

- 🔒 Never commit your `.env` file or session string to version control
- 🔑 Treat your session string like a password - it provides full account access
- 🛡️ Use environment variables or secrets management in production
- ⚠️ Running multiple instances with the same session may cause conflicts

## Troubleshooting

**"Could not find the input entity"**
- Make sure you're logged into the correct Telegram account
- Verify the chat/user you're trying to message exists

**Connection issues**
- Check your internet connection
- Verify your API credentials are correct
- Ensure you're not running multiple instances with the same session

**Publisher not receiving messages**
- Check publisher-specific logs in the console
- Verify publisher configuration (URLs, credentials, etc.)
- Ensure your endpoint/service is accessible

**Some publishers fail but others work**
- This is expected behavior - failures are isolated
- Check the specific publisher logs for error details
- Failed publishers don't affect successful ones

## Development

```bash
# Install dependencies
npm install

# Run in development mode with hot reload
npm run dev

# Build TypeScript
npm run build

# Run production build
npm start
```

## License

MIT

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

---

Built with ❤️ using [GramJS](https://github.com/gram-js/gramjs)
