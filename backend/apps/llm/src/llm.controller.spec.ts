import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { SynthesizeQueryDto, SynthesizeResponse } from '@app/contracts';
import { LlmController } from './llm.controller';
import { RagService } from './rag/rag.service';

describe('LlmController', () => {
  let controller: LlmController;
  const ragService = {
    synthesize: jest.fn(
      (request: SynthesizeQueryDto): Promise<SynthesizeResponse> =>
        Promise.resolve({
          overview: request.query,
          citations: [],
        }),
    ),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [LlmController],
      providers: [{ provide: RagService, useValue: ragService }],
    }).compile();

    controller = module.get<LlmController>(LlmController);
  });

  it('passes the synthesis request to RagService', async () => {
    const request: SynthesizeQueryDto = {
      query: 'What does the passage say?',
      chunks: [
        {
          chunkId: 'chunk-1',
          bookId: 'book-1',
          content: 'A relevant passage.',
        },
      ],
    };
    const response: SynthesizeResponse = {
      overview: 'The passage says ...',
      citations: [],
    };

    ragService.synthesize.mockResolvedValue(response);

    await expect(controller.synthesize(request)).resolves.toEqual(response);
    expect(ragService.synthesize).toHaveBeenCalledWith(request);
  });
});
