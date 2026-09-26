import { Kafka, Producer, SASLOptions } from "kafkajs";
import { MessagePublisher } from "../ports/MessagePublisher";

export interface KafkaPublisherOptions {
  brokers: string[];
  topic: string;
  clientId?: string;
  ssl?: boolean;
  sasl?: SASLOptions | undefined;
}

/**
 * Publisher Kafka-compatível (funciona com Apache Kafka e Redpanda,
 * que expõe o mesmo protocolo). Opcional: sem brokers/topic, ignora.
 */
export class KafkaPublisher implements MessagePublisher {
  private producer: Producer | null = null;
  private connecting: Promise<void> | null = null;
  private kafka: Kafka | null = null;

  constructor(private opts: KafkaPublisherOptions) {
    if (opts.brokers.length === 0 || !opts.topic) {
      console.warn("⚠️ Kafka/Redpanda não configurado. KafkaPublisher não vai enviar mensagens.");
      return;
    }
    this.kafka = new Kafka({
      clientId: opts.clientId ?? "telegram-forwarder",
      brokers: opts.brokers,
      ssl: opts.ssl,
      sasl: opts.sasl,
      retry: { initialRetryTime: 500, retries: 5 },
    });
    this.producer = this.kafka.producer({ allowAutoTopicCreation: true });
  }

  get enabled(): boolean {
    return this.producer !== null && this.opts.brokers.length > 0 && !!this.opts.topic;
  }

  private async ensureConnected(): Promise<Producer> {
    if (!this.producer) throw new Error("KAFKA_BROKERS/KAFKA_TOPIC não configurados");
    if (!this.connecting) {
      this.connecting = this.producer.connect().then(() => {
        console.log(`✅ [KafkaPublisher] conectado, tópico "${this.opts.topic}" pronto`);
      });
    }
    await this.connecting;
    return this.producer;
  }

  async publish(data: any): Promise<void> {
    if (!this.enabled) {
      console.warn("⚠️ Kafka/Redpanda não configurado. Mensagem ignorada.");
      return;
    }
    try {
      const producer = await this.ensureConnected();
      await producer.send({
        topic: this.opts.topic,
        messages: [
          {
            key: data?.chatId ? String(data.chatId) : undefined,
            value: JSON.stringify(data),
          },
        ],
      });
      console.log(`✅ [KafkaPublisher] mensagem enviada p/ tópico "${this.opts.topic}"`);
    } catch (error: any) {
      this.connecting = null;
      console.error("❌ [KafkaPublisher] erro ao publicar:", error.message);
      throw error;
    }
  }

  async close(): Promise<void> {
    try {
      await this.producer?.disconnect();
    } catch {
      // ignora erro no shutdown
    } finally {
      this.connecting = null;
    }
  }
}
