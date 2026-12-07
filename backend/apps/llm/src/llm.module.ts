import { Module } from '@nestjs/common';
import { LlmController } from './llm.controller';
import { LlmService } from './llm.service';
import { OllamaService } from './ollama/ollama.service';
import { RagService } from './rag/rag.service';

@Module({
  imports: [],
  controllers: [LlmController],
  providers: [LlmService, OllamaService, RagService],
})
export class LlmModule {}
