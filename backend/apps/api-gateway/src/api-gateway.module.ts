import { Module } from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { QUEUES, SERVICES } from '@app/contracts';
import { ApiGatewayController } from './api-gateway.controller';
import { ApiGatewayService } from './api-gateway.service';
import { AuthGuard } from './auth.guard';
import { AuthGatewayController } from './auth.controller';
import { BooksGatewayController } from './books.controller';
import { EvaluationGatewayController } from './evaluation.controller';
import { HealthController } from './health.controller';
import { MiniLmEvaluationGatewayController } from './minilm-evaluation.controller';
import { IndexingGatewayController } from './indexing.controller';
import { SearchGatewayController } from './search.controller';
import { RagGatewayController } from './rag.controller';

const rmqClient = (name: string, queue: string) => ({
  name,
  transport: Transport.RMQ as const,
  options: {
    urls: [process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672'],
    queue,
    queueOptions: { durable: true },
  },
});

@Module({
  imports: [
    ClientsModule.register([
      rmqClient(SERVICES.AUTH, QUEUES.AUTH),
      rmqClient(SERVICES.BOOK, QUEUES.BOOK),
      rmqClient(SERVICES.INDEXING, QUEUES.INDEXING),
      rmqClient(SERVICES.RETRIEVAL, QUEUES.RETRIEVAL),
      rmqClient(SERVICES.LLM, QUEUES.LLM),
    ]),
  ],
  controllers: [
    ApiGatewayController,
    AuthGatewayController,
    BooksGatewayController,
    EvaluationGatewayController,
    HealthController,
    MiniLmEvaluationGatewayController,
    IndexingGatewayController,
    SearchGatewayController,
    RagGatewayController,
  ],
  providers: [ApiGatewayService, AuthGuard],
})
export class ApiGatewayModule {}
