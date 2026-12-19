import { BadRequestException, Controller, HttpException } from '@nestjs/common';
import { MessagePattern, Payload, RpcException } from '@nestjs/microservices';
import {
  EvalCalculateNdcgDto,
  EvalMiniLmDto,
  EvalPoolChunksDto,
  EvalUpdateQrelsDto,
  PATTERNS,
} from '@app/contracts';

import { EvaluationService } from './evaluation.service';
import { MiniLmEvaluationService } from './minilm-evaluation.service';

// HttpExceptions don't survive the RMQ transport; re-throw them as
// RpcException({ statusCode, message }) so the gateway maps them back to HTTP.
function toRpc(err: unknown): never {
  if (err instanceof HttpException) {
    throw new RpcException({
      statusCode: err.getStatus(),
      message: err.message,
    });
  }
  throw err;
}

@Controller()
export class EvaluationController {
  constructor(
    private readonly evaluationService: EvaluationService,
    private readonly miniLmEvaluationService: MiniLmEvaluationService,
  ) {}

  // Pool unique chunks from BM25, Dense, and Hybrid retrieval.
  @MessagePattern(PATTERNS.RETRIEVAL.EVAL_POOL)
  async create_chunk_pool(@Payload() dto: EvalPoolChunksDto) {
    try {
      const pool = await this.evaluationService.pool_chunks(dto.query, dto.k);
      const qrels = this.evaluationService.build_qrels(pool.pooledChunks);

      return {
        ...pool,
        totalChunks: pool.pooledChunks.length,
        qrels: Object.fromEntries(qrels),
      };
    } catch (err) {
      toRpc(err);
    }
  }

  // Submit human relevance judgments.
  @MessagePattern(PATTERNS.RETRIEVAL.EVAL_UPDATE_QRELS)
  update_qrels(@Payload() dto: EvalUpdateQrelsDto) {
    try {
      const qrels = new Map<string, number | null>(
        Object.entries(dto.qrels ?? {}),
      );

      this.evaluationService.set_relevance_batch(qrels, dto.judgments ?? {});

      return {
        message: 'Relevance judgments updated successfully.',
        qrels: Object.fromEntries(qrels),
      };
    } catch (err) {
      toRpc(err);
    }
  }

  // Calculate NDCG@K.
  @MessagePattern(PATTERNS.RETRIEVAL.EVAL_NDCG)
  calculate_ndcg(@Payload() dto: EvalCalculateNdcgDto) {
    try {
      const qrels = new Map<string, number | null>(
        Object.entries(dto.qrels ?? {}),
      );

      // Convert ranked chunk IDs into relevance grades.
      const rankedRelevance = (dto.rankedChunkIds ?? []).map((chunkId) => {
        const relevance = qrels.get(chunkId);

        if (relevance === undefined || relevance === null) {
          throw new BadRequestException(
            `Missing relevance judgment for chunk ${chunkId}.`,
          );
        }

        return relevance;
      });

      const result = this.evaluationService.ndcg_at_k(rankedRelevance, dto.k);

      return {
        metric: `NDCG@${dto.k}`,
        ...result,
        rankedChunkIds: (dto.rankedChunkIds ?? []).slice(0, dto.k),
      };
    } catch (err) {
      toRpc(err);
    }
  }

  // Run the query through hybrid search and score the results with all-MiniLM-L6-v2.
  @MessagePattern(PATTERNS.RETRIEVAL.EVAL_MINILM)
  async evaluate_with_minilm(@Payload() dto: EvalMiniLmDto) {
    try {
      return await this.miniLmEvaluationService.evaluate(dto);
    } catch (err) {
      toRpc(err);
    }
  }
}
