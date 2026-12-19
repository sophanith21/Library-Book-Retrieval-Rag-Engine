import {
  BadRequestException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { EvalMiniLmDto } from '@app/contracts';
import { KNOWLEDGE_POOL } from '@app/knowledge-db';
import { Pool } from 'pg';
import { RetrievalService } from '../retrieval/src/retrieval.service';

export const MINILM_MODEL = 'sentence-transformers/all-MiniLM-L6-v2';
export const MINILM_DIMENSIONS = 384;

const DEFAULT_MINILM_API_URL = 'http://evaluation-minilm:80';
// TEI's default --max-client-batch-size is 32.
const BATCH_SIZE = 32;
const TIMEOUT_MS = 30_000;
// How many hybrid results are evaluated (hybrid search's default page size).
const HYBRID_TOP_K = 10;

export interface MiniLmHybridResult {
  /** bookId:chapterNo:chunkNo of the book's best chunk in hybrid search. */
  chunkId: string;
  bookId: string;
  title: string;
  /** 1-based position in the hybrid (RRF) ranking. */
  hybridRank: number;
  /** Hybrid RRF score. */
  hybridScore: number;
  sparseRank?: number;
  denseRank?: number;
  /** Cosine similarity between the query and the chunk under MiniLM. */
  miniLmSimilarity: number;
  /** 1-based position when the hybrid results are re-ranked by MiniLM. */
  miniLmRank: number;
}

export interface MiniLmEvaluation {
  model: string;
  query: string;
  k: number;
  /** Results in hybrid order, each with its MiniLM similarity. */
  results: MiniLmHybridResult[];
  /** Chunk IDs re-ranked by MiniLM similarity, best first. */
  miniLmRanking: string[];
  meanSimilarity: number;
  /**
   * Spearman rank correlation between the hybrid ranking and the MiniLM
   * ranking (1 = same order, 0 = unrelated, -1 = reversed). Null with < 2 results.
   */
  rankCorrelation: number | null;
}

/**
 * Runs a query through hybrid search, then scores each returned chunk against
 * the query with sentence-transformers/all-MiniLM-L6-v2 (served by its own
 * TEI container) to compare hybrid's ranking with MiniLM's semantic similarity.
 * Embeddings are computed on the fly; nothing is stored.
 */
@Injectable()
export class MiniLmEvaluationService {
  private readonly logger = new Logger(MiniLmEvaluationService.name);
  private readonly apiUrl = (
    process.env.MINILM_EMBEDDING_API_URL ?? DEFAULT_MINILM_API_URL
  ).replace(/\/+$/, '');

  constructor(
    @Inject(forwardRef(() => RetrievalService))
    private readonly retrievalService: RetrievalService,
    @Inject(KNOWLEDGE_POOL) private readonly pool: Pool,
  ) {}

  async evaluate(dto: EvalMiniLmDto): Promise<MiniLmEvaluation> {
    const query = String(dto?.query ?? '').trim();
    if (!query) {
      throw new BadRequestException('Query must be a non-empty string.');
    }

    const hybrid = await this.retrievalService.hybridSearch({
      query,
      limit: HYBRID_TOP_K,
      offset: 0,
    });

    const hits = hybrid.results.map((r, index) => ({
      chunkId: `${r.bookId}:${r.chapterNo}:${r.chunkNo}`,
      bookId: r.bookId,
      title: r.title,
      chapterNo: r.chapterNo,
      chunkNo: r.chunkNo,
      hybridRank: index + 1,
      hybridScore: r.score,
      sparseRank: r.sparseRank,
      denseRank: r.denseRank,
    }));

    if (hits.length === 0) {
      return {
        model: MINILM_MODEL,
        query,
        k: HYBRID_TOP_K,
        results: [],
        miniLmRanking: [],
        meanSimilarity: 0,
        rankCorrelation: null,
      };
    }

    const passages = await this.load_passages(hits);
    const missing = hits.filter((h) => !passages.has(h.chunkId));
    if (missing.length > 0) {
      throw new Error(
        `Chunk text not found for: ${missing.map((h) => h.chunkId).join(', ')}`,
      );
    }

    const [queryVector, ...chunkVectors] = await this.embed([
      query,
      ...hits.map((h) => passages.get(h.chunkId)!),
    ]);

    const similarities = chunkVectors.map((vec) =>
      this.cosine(queryVector, vec),
    );

    const order = similarities
      .map((similarity, index) => ({ similarity, index }))
      .sort((a, b) => b.similarity - a.similarity || a.index - b.index);

    const miniLmRankByIndex = new Map<number, number>();
    order.forEach((entry, position) =>
      miniLmRankByIndex.set(entry.index, position + 1),
    );

    const results: MiniLmHybridResult[] = hits.map((hit, index) => ({
      chunkId: hit.chunkId,
      bookId: hit.bookId,
      title: hit.title,
      hybridRank: hit.hybridRank,
      hybridScore: hit.hybridScore,
      sparseRank: hit.sparseRank,
      denseRank: hit.denseRank,
      miniLmSimilarity: similarities[index],
      miniLmRank: miniLmRankByIndex.get(index)!,
    }));

    return {
      model: MINILM_MODEL,
      query,
      k: HYBRID_TOP_K,
      results,
      miniLmRanking: order.map((entry) => hits[entry.index].chunkId),
      meanSimilarity:
        similarities.reduce((sum, s) => sum + s, 0) / similarities.length,
      rankCorrelation: this.spearman(results),
    };
  }

  // Full text of each hybrid result's chunk, keyed by bookId:chapterNo:chunkNo.
  private async load_passages(
    hits: { bookId: string; chapterNo: number; chunkNo: number }[],
  ): Promise<Map<string, string>> {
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
        hits.map((h) => h.bookId),
        hits.map((h) => h.chapterNo),
        hits.map((h) => h.chunkNo),
      ],
    );

    return new Map(
      rows.map((r) => [
        `${r.book_id}:${r.chapter_no}:${r.chunk_no}`,
        r.content,
      ]),
    );
  }

  // Spearman's rho between hybrid rank and MiniLM rank (ranks have no ties).
  private spearman(results: MiniLmHybridResult[]): number | null {
    const n = results.length;
    if (n < 2) return null;
    const sumSq = results.reduce(
      (sum, r) => sum + (r.hybridRank - r.miniLmRank) ** 2,
      0,
    );
    return 1 - (6 * sumSq) / (n * (n * n - 1));
  }

  // TEI POST /embed, in batches.
  private async embed(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE);
      const data = await this.post_embed(batch);
      for (const vec of data) {
        if (!Array.isArray(vec) || vec.length !== MINILM_DIMENSIONS) {
          throw new Error(
            `MiniLM embedding dimension mismatch: expected ${MINILM_DIMENSIONS}, got ${Array.isArray(vec) ? vec.length : typeof vec}`,
          );
        }
        vectors.push(vec);
      }
    }
    return vectors;
  }

  private async post_embed(inputs: string[]): Promise<number[][]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${this.apiUrl}/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inputs, normalize: true, truncate: true }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        this.logger.error(
          `MiniLM embed failed (${res.status} ${res.statusText}): ${body.slice(0, 300)}`,
        );
        throw new Error(`MiniLM embedding service returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as number[][] | number[];
      if (Array.isArray(data) && typeof data[0] === 'number') {
        return [data as number[]];
      }
      return data as number[][];
    } finally {
      clearTimeout(timer);
    }
  }

  private cosine(a: number[], b: number[]): number {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 ? 0 : dot / denom;
  }
}
