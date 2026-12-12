import {
  BadRequestException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { KNOWLEDGE_POOL } from '@app/knowledge-db';
import { Pool } from 'pg';
import { RetrievalService } from '../retrieval/src/retrieval.service';

// The search endpoints clamp `limit` to 50.
const MAX_POOL_K = 50;

export interface RetrievedChunk {
  chunkId: string;
  bookId: string;
  title: string;
}

export interface NdcgResult {
  score: number;
  dcg: number;
  idcg: number;
  /** Human grades in the order the method ranked the chunks (top K). */
  actualRelevance: number[];
  /** The same grades sorted best-first: the ranking IDCG is computed from. */
  idealRelevance: number[];
}

export interface PooledChunks {
  query: string;
  k: number;
  rankings: Record<'bm25' | 'dense' | 'hybrid', RetrievedChunk[]>;
  pooledChunks: string[];
  /** Full chunk text for each pooled chunk, for human judging. */
  passages: Record<string, string>;
}

type Qrels = Map<string, number | null>;

@Injectable()
export class EvaluationService {
  private readonly logger = new Logger(EvaluationService.name);

  constructor(
    @Inject(forwardRef(() => RetrievalService))
    private readonly retrievalService: RetrievalService,
    @Inject(KNOWLEDGE_POOL) private readonly pool: Pool,
  ) {}

  // Calculate Normalized Discounted Cumulative Gain at K, with the working
  // (actual and ideal relevance lists, DCG and IDCG) so results can be checked.
  async ndcg_at_k(rankedRelevance: number[], k: number): Promise<NdcgResult> {
    if (!Number.isInteger(k) || k <= 0) {
      throw new BadRequestException('K must be a positive integer.');
    }

    if (
      !rankedRelevance.every(
        (grade) =>
          Number.isFinite(grade) &&
          Number.isInteger(grade) &&
          grade >= 0 &&
          grade <= 3,
      )
    ) {
      throw new BadRequestException(
        'Relevance grades must be integers between 0 and 3.',
      );
    }

    // Calculate DCG using the actual retrieval ranking.
    const actualRelevance = rankedRelevance.slice(0, k);
    const dcg = this.calculate_dcg(actualRelevance);

    // Calculate IDCG using the ideal relevance ranking.
    const idealRelevance = [...rankedRelevance]
      .sort((a, b) => b - a)
      .slice(0, k);

    const idcg = this.calculate_dcg(idealRelevance);

    if (idcg === 0) {
      this.logger.warn('NDCG is undefined because IDCG is zero.');
    }

    return {
      score: idcg === 0 ? 0 : dcg / idcg,
      dcg,
      idcg,
      actualRelevance,
      idealRelevance,
    };
  }

  // Calculate Discounted Cumulative Gain.
  private calculate_dcg(relevanceGrades: number[]): number {
    return relevanceGrades.reduce((dcg, relevance, index) => {
      const rank = index + 1;

      const gain = Math.pow(2, relevance) - 1;
      const discount = Math.log2(rank + 1);

      return dcg + gain / discount;
    }, 0);
  }

  // Run the query through BM25 (/search), dense (/search/dense) and hybrid
  // (/search/hybrid) retrieval, then pool the unique top-K chunks.
  async pool_chunks(query: string, k: number): Promise<PooledChunks> {
    const trimmed = String(query ?? '').trim();
    if (!trimmed) {
      throw new BadRequestException('Query must be a non-empty string.');
    }
    if (!Number.isInteger(k) || k <= 0 || k > MAX_POOL_K) {
      throw new BadRequestException(
        `K must be an integer between 1 and ${MAX_POOL_K}.`,
      );
    }

    const [bm25, dense, hybrid] = await Promise.all([
      this.retrievalService.search({ query: trimmed, limit: k, offset: 0 }),
      this.retrievalService.denseSearch({
        query: trimmed,
        limit: k,
        offset: 0,
      }),
      this.retrievalService.hybridSearch({
        query: trimmed,
        limit: k,
        offset: 0,
      }),
    ]);

    const rankings = {
      bm25: this.to_chunks(bm25.results).slice(0, k),
      dense: this.to_chunks(dense.results).slice(0, k),
      hybrid: this.to_chunks(hybrid.results).slice(0, k),
    };

    const pooledChunks = new Set<string>();
    for (const results of Object.values(rankings)) {
      for (const chunk of results) {
        pooledChunks.add(chunk.chunkId);
      }
    }

    const pooled = [...pooledChunks];
    const passages = await this.load_passages(pooled);

    return { query: trimmed, k, rankings, pooledChunks: pooled, passages };
  }

  // Load the full text of each chunk ("bookId:chapterNo:chunkNo") so judges
  // read exactly the passage that was retrieved.
  private async load_passages(
    chunkIds: string[],
  ): Promise<Record<string, string>> {
    if (chunkIds.length === 0) return {};

    const keys = chunkIds.map((id) => {
      const [chunkNo, chapterNo, ...book] = id.split(':').reverse();
      return {
        bookId: book.reverse().join(':'),
        chapterNo: Number(chapterNo),
        chunkNo: Number(chunkNo),
      };
    });

    const { rows } = await this.pool.query<{
      book_id: string;
      chapter_no: number;
      chunk_no: number;
      content: string;
    }>(
      `SELECT c.book_id, c.chapter_no, c.chunk_no, c.content
         FROM knowledge.chunks c
         JOIN unnest($1::text[], $2::int[], $3::int[]) AS k(book_id, chapter_no, chunk_no)
           ON c.book_id = k.book_id
          AND c.chapter_no = k.chapter_no
          AND c.chunk_no = k.chunk_no`,
      [
        keys.map((k) => k.bookId),
        keys.map((k) => k.chapterNo),
        keys.map((k) => k.chunkNo),
      ],
    );

    return Object.fromEntries(
      rows.map((r) => [
        `${r.book_id}:${r.chapter_no}:${r.chunk_no}`,
        r.content,
      ]),
    );
  }

  // The search endpoints don't expose the DB chunk id on their results, so
  // identify a chunk by its stable position: bookId:chapterNo:chunkNo.
  private to_chunks(
    results: {
      bookId: string;
      title: string;
      chapterNo: number;
      chunkNo: number;
    }[],
  ): RetrievedChunk[] {
    return results.map((r) => ({
      chunkId: `${r.bookId}:${r.chapterNo}:${r.chunkNo}`,
      bookId: r.bookId,
      title: r.title,
    }));
  }

  // Build an empty Qrels set for human relevance judgments.
  build_qrels(pooledChunks: string[]): Qrels {
    return new Map(pooledChunks.map((chunkId) => [chunkId, null]));
  }

  // Update relevance judgments for multiple chunks.
  set_relevance_batch(qrels: Qrels, judgments: Record<string, number>): void {
    // Validate all judgments before applying them.
    for (const [chunkId, relevance] of Object.entries(judgments)) {
      if (!qrels.has(chunkId)) {
        throw new BadRequestException(
          `Chunk ${chunkId} does not exist in Qrels.`,
        );
      }

      if (!Number.isInteger(relevance) || relevance < 0 || relevance > 3) {
        throw new BadRequestException(
          `Invalid relevance grade for chunk ${chunkId}.`,
        );
      }
    }

    // Apply judgments after validating all entries.
    for (const [chunkId, relevance] of Object.entries(judgments)) {
      qrels.set(chunkId, relevance);
    }
  }
}
