import * as dotenv from "dotenv";
import { TelegramService } from "./infra/telegramClient";
import { MessageHandler } from "./application/handleMessage";
import { WebhookPublisher } from "./adapters/WebhookPublisher";
import { RabbitMQPublisher } from "./adapters/RabbitMQPublisher";
import { KafkaPublisher } from "./adapters/KafkaPublisher";
import { HealthCheckServer } from "./infra/healthCheck";

dotenv.config();

const apiId = Number(process.env.API_ID);
const apiHash = process.env.API_HASH ?? "";
const session = process.env.TELEGRAM_SESSION ?? "";
const webhookUrl = process.env.WEBHOOK_URL ?? "";
const rabbitUrl = process.env.RABBITMQ_URL ?? "";
const rabbitQueue = process.env.RABBITMQ_QUEUE ?? "telegram-messages";
const kafkaBrokers = (process.env.KAFKA_BROKERS ?? "").split(",").map(s => s.trim()).filter(Boolean);
const kafkaTopic = process.env.KAFKA_TOPIC ?? "";
const kafkaClientId = process.env.KAFKA_CLIENT_ID ?? "telegram-forwarder";
const kafkaSsl = (process.env.KAFKA_SSL ?? "false").toLowerCase() === "true";
const kafkaSaslUser = process.env.KAFKA_SASL_USERNAME ?? "";
const kafkaSaslPass = process.env.KAFKA_SASL_PASSWORD ?? "";
const kafkaSaslMech = (process.env.KAFKA_SASL_MECHANISM ?? "scram-sha-256") as "plain" | "scram-sha-256" | "scram-sha-512";
const port = Number(process.env.PORT) || 3000;

console.log("🚀 Starting Telegram Bot with the following configuration:")
console.log(`- API ID: ${apiId}`)
console.log(`- API Hash: ${apiHash ? "✅ Provided" : "❌ Missing"}`)
console.log(`- Session: ${session} (${session ? "✅ Provided" : "❌ Missing"})`)
console.log(`- Webhook URL: ${webhookUrl ? "✅ Provided" : "❌ Missing"}`)
console.log(`- RabbitMQ URL: ${rabbitUrl ? "✅ Provided" : "❌ Missing"}`)
console.log(`- RabbitMQ Queue: ${rabbitQueue}`);
console.log(`- Kafka Brokers: ${kafkaBrokers.length > 0 ? kafkaBrokers.join(",") : "❌ Missing"}`)
console.log(`- Kafka Topic: ${kafkaTopic || "❌ Missing"}`);
console.log(`- Health Check Port: ${port}`);

async function startApp() {
  const telegram = new TelegramService(apiId, apiHash, session);

  // Start health check server
  const healthCheck = new HealthCheckServer(telegram, port, process.env.SEARCH_TOKEN ?? "");
  healthCheck.start();

  const client = await telegram.connect();

  // Fetch dialogs so gramJS registers all groups/channels for receiving updates
  const dialogs = await client.getDialogs();
  console.log(`📋 Loaded ${dialogs.length} dialogs:`);
  for (const d of dialogs) {
    console.log(`  - [${d.isGroup ? 'GROUP' : d.isChannel ? 'CHANNEL' : 'PRIVATE'}] ${d.title || d.name} (id: ${d.id})`);
  }

  const publishers = [
    new WebhookPublisher(webhookUrl),
    new RabbitMQPublisher(rabbitUrl, rabbitQueue),
    new KafkaPublisher({
      brokers: kafkaBrokers,
      topic: kafkaTopic,
      clientId: kafkaClientId,
      ssl: kafkaSsl,
      sasl: kafkaSaslUser && kafkaSaslPass
        ? { mechanism: kafkaSaslMech, username: kafkaSaslUser, password: kafkaSaslPass }
        : undefined,
    }),
  ];

  const handler = new MessageHandler(publishers);

  // Diagnóstico: loga os updates crus que o servidor entrega (push)
  telegram.logRawUpdates();

  // Encaminhamento confiável via polling (pull), independente do push instável
  const pollMs = Number(process.env.POLL_INTERVAL_MS) || 5000;
  await telegram.startPolling((message, chatId) => handler.forward(message, chatId), pollMs);

  await client.sendMessage("me", { message: "🤖 Bot started and listening!" });
}

startApp()
  .catch(console.error);