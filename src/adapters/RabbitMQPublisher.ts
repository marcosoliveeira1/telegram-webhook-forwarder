import amqp from "amqplib";
import { MessagePublisher } from "../ports/MessagePublisher";

export class RabbitMQPublisher implements MessagePublisher {
  private connection: amqp.ChannelModel | null = null;
  private channel: amqp.Channel | null = null;
  private connecting: Promise<void> | null = null;

  constructor(
    private url: string,
    private queue: string = "telegram-messages"
  ) {
    if (!url) {
      console.warn("⚠️ RABBITMQ_URL vazio. RabbitMQPublisher não vai enviar mensagens.");
    }
  }

  private async ensureConnected(): Promise<amqp.Channel> {
    if (this.channel) return this.channel;
    if (!this.url) throw new Error("RABBITMQ_URL não configurado");

    if (!this.connecting) {
      this.connecting = (async () => {
        const conn = await amqp.connect(this.url);
        this.connection = conn;
        conn.on("error", (err: any) => {
          console.error("❌ [RabbitMQPublisher] erro na conexão:", err.message);
          this.connection = null;
          this.channel = null;
          this.connecting = null;
        });
        conn.on("close", () => {
          console.warn("⚠️ [RabbitMQPublisher] conexão fechada. Reconecta no próximo publish.");
          this.connection = null;
          this.channel = null;
          this.connecting = null;
        });
        this.channel = await conn.createChannel();
        await this.channel.assertQueue(this.queue, { durable: true });
        console.log(`✅ [RabbitMQPublisher] conectado, fila "${this.queue}" pronta`);
      })();
    }
    await this.connecting;
    if (!this.channel) throw new Error("Falha ao criar channel RabbitMQ");
    return this.channel;
  }

  async publish(data: any): Promise<void> {
    if (!this.url) {
      console.warn("⚠️ RABBITMQ_URL não configurado. Mensagem ignorada.");
      return;
    }
    try {
      const ch = await this.ensureConnected();
      const ok = ch.sendToQueue(this.queue, Buffer.from(JSON.stringify(data)), {
        persistent: true,
        contentType: "application/json",
      });
      if (!ok) {
        console.warn("⚠️ [RabbitMQPublisher] buffer cheio, mensagem enfileirada na memória do client");
      } else {
        console.log(`✅ [RabbitMQPublisher] mensagem enviada p/ fila "${this.queue}"`);
      }
    } catch (error: any) {
      // Força reconexão na próxima tentativa
      this.channel = null;
      this.connecting = null;
      console.error("❌ [RabbitMQPublisher] erro ao publicar:", error.message);
      throw error;
    }
  }

  async close(): Promise<void> {
    try {
      await this.channel?.close();
      await this.connection?.close();
    } catch {
      // ignora erro no shutdown
    } finally {
      this.channel = null;
      this.connection = null;
      this.connecting = null;
    }
  }
}
