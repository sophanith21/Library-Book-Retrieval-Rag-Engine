import { Controller, HttpException } from '@nestjs/common';
import { MessagePattern, Payload, RpcException } from '@nestjs/microservices';
import {
  PATTERNS,
  SynthesizeQueryDto,
  SynthesizeResponse,
} from '@app/contracts';
import { RagService } from './rag/rag.service';

@Controller()
export class LlmController {
  constructor(private readonly ragService: RagService) {}

  @MessagePattern(PATTERNS.LLM.SYNTHESIZE)
  async synthesize(
    @Payload() dto: SynthesizeQueryDto,
  ): Promise<SynthesizeResponse> {
    try {
      return await this.ragService.synthesize(dto);
    } catch (err) {
      // HttpExceptions don't survive the RMQ transport (Nest turns them into
      // a generic "Internal server error"), so forward status + message in an
      // RpcException that the gateway's rpc() helper understands.
      if (err instanceof HttpException) {
        throw new RpcException({
          statusCode: err.getStatus(),
          message: err.message,
        });
      }
      throw err;
    }
  }
}
