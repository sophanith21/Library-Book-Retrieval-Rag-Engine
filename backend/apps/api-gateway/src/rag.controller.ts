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
import { rpc } from './rpc-client';

/**
 * Passages sent to the LLM. The model's prompt-reading time grows with every
 * passage (~5 s each on CPU), so keep this small. Override with RAG_TOP_K.
 */
const RAG_CONTEXT_CHUNKS = Number(process.env.RAG_TOP_K ?? 3);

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

    const retrieval = await rpc<HybridSearchResponse>(
      this.retrievalClient,
      PATTERNS.RETRIEVAL.HYBRID_SEARCH,
      { query, topKChunks: RAG_CONTEXT_CHUNKS, rrfK: 60 },
      { service: 'Retrieval', timeoutMs: 30_000 },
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

    return rpc<SynthesizeResponse>(
      this.llmClient,
      PATTERNS.LLM.SYNTHESIZE,
      synthesisRequest,
      { service: 'LLM', timeoutMs: 150_000 },
    );
  }
}