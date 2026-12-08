import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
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
  synthesize(
    @Payload() dto: SynthesizeQueryDto,
  ): Promise<SynthesizeResponse> {
    return this.ragService.synthesize(dto);
  }
}