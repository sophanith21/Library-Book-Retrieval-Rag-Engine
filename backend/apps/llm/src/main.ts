import { initTelemetry, OtelLogger } from '@app/observability';

initTelemetry('llm');

import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { QUEUES } from '@app/contracts';
import { LlmModule } from './llm.module';

async function bootstrap() {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(
    LlmModule,
    {
      logger: new OtelLogger('llm'),
      transport: Transport.RMQ,
      options: {
        urls: [
          process.env.RABBITMQ_URL ??
            'amqp://guest:guest@localhost:5672',
        ],
        queue: QUEUES.LLM,
        queueOptions: { durable: true },
      },
    },
  );

  app.enableShutdownHooks();
  await app.listen();
}

void bootstrap();