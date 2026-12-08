import {
  BadRequestException,
  Body,
  Controller,
  Inject,
  Post,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  HybridSearchResponse,
  PATTERNS,
  SERVICES,
  SynthesizeQueryDto,
  SynthesizeResponse,
} from '@app/contracts';
import { firstValueFrom, timeout } from 'rxjs';

interface AskBody {
  query?: string;
}

@Controller('rag')
export class RagGatewayController {
  constructor(
    @Inject(SERVICES.RETRIEVAL)
    private readonly retrievalClient: ClientProxy,
    @Inject(SERVICES.LLM)
    private readonly llmClient: ClientProxy,
  ) {}

  @Post('ask')
  async ask(@Body() body: AskBody): Promise<SynthesizeResponse> {
    if (typeof body?.query !== 'string' || !body.query.trim()) {
      throw new BadRequestException('Question cannot be empty');
    }

    const query = body.query.trim();

    const retrieval = await firstValueFrom(
      this.retrievalClient
        .send<HybridSearchResponse>(
          PATTERNS.RETRIEVAL.HYBRID_SEARCH,
          {
            query,
            topKChunks: 5,
            rrfK: 60,
          },
        )
        .pipe(timeout(30_000)),
    );

    const booksById = new Map(
      retrieval.books.map((book) => [book.bookId, book]),
    );

    const synthesisRequest: SynthesizeQueryDto = {
      query,
      chunks: retrieval.topFusedChunks.map((chunk) => {
        const book = booksById.get(chunk.bookId);

        return {
          chunkId: String(chunk.chunkId),
          bookId: chunk.bookId,
          title: chunk.title ?? book?.title,
          author: chunk.author ?? book?.author,
          chapterNo: chunk.chapterNo,
          content: chunk.content,
        };
      }),
    };

    return firstValueFrom(
      this.llmClient
        .send<SynthesizeResponse>(
          PATTERNS.LLM.SYNTHESIZE,
          synthesisRequest,
        )
        .pipe(timeout(150_000)),
    );
  }
}