import { Injectable, Logger } from '@nestjs/common';
import {
  DenseSearchQueryDto,
  DenseSearchResponse,
  HybridSearchQueryDto,
  HybridSearchResponse,
  HybridSearchResultItem,
  RankedChunk,
  SearchQueryDto,
  SearchResponse,
  SearchResultBookCard,
} from '@app/contracts';
import { EmbeddingService } from '@app/embeddings';
import { analyzeQuery } from '@app/text-analysis';
import { Bm25SearchRepository } from './bm25-search.repository';
import { DenseSearchRepository } from './dense-search.repository';
import { buildSnippet, TermSpan } from './snippet';
import { reciprocalRankFusion } from './rrf';

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const MAX_OFFSET = 1000;
const MAX_QUERY_LENGTH = 500;
const DEFAULT_TOP_K_CHUNKS = 20;
const MAX_TOP_K_CHUNKS = 100;

const clampInt = (
  value: unknown,
  fallback: number,
  min: number,
  max: number,
) => {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

@Injectable()
export class RetrievalService {
  private readonly logger = new Logger(RetrievalService.name);

  constructor(
    private readonly repo: Bm25SearchRepository,
    private readonly denseRepo: DenseSearchRepository,
    private readonly embeddings: EmbeddingService,
  ) {}

  async search(dto: SearchQueryDto): Promise<SearchResponse> {
    const startedAt = Date.now();
    const query = String(dto?.query ?? '').slice(0, MAX_QUERY_LENGTH);
    const limit = clampInt(dto?.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = clampInt(dto?.offset, 0, 0, MAX_OFFSET);

    // Same analyzer as the indexer, so query terms match index terms.
    const terms = analyzeQuery(query);
    const empty: SearchResponse = {
      query,
      terms,
      total: 0,
      limit,
      offset,
      tookMs: 0,
      results: [],
    };
    if (terms.length === 0) return { ...empty, tookMs: Date.now() - startedAt };

    const termIds = [...(await this.repo.lookupTerms(terms)).values()];
    if (termIds.length === 0) {
      return { ...empty, tookMs: Date.now() - startedAt };
    }

    const { total, hits } = await this.repo.rankBooks(termIds, limit, offset);
    const spans = await this.repo.termSpans(
      hits.map((h) => h.chunkId),
      termIds,
    );

    return {
      query,
      terms,
      total,
      limit,
      offset,
      tookMs: Date.now() - startedAt,
      results: hits.map((h) => ({
        bookId: h.bookId,
        title: h.title ?? h.bookId,
        author: h.author,
        score: h.score,
        matchedTerms: h.matchedTerms,
        chapterNo: h.chapterNo,
        chunkNo: h.chunkNo,
        snippet: buildSnippet(h.content, spans.get(h.chunkId) ?? []),
      })),
    };
  }

  /**
   * Dense semantic retrieval: encodes the query with the same embedding model
   * (BAAI/bge-small-en-v1.5) and queries the pgvector HNSW cosine index.
   * Returns both deduplicated book results and top-K ranked chunks for RRF/RAG.
   */
  async denseSearch(dto: DenseSearchQueryDto): Promise<DenseSearchResponse> {
    const startedAt = Date.now();
    const query = String(dto?.query ?? '')
      .trim()
      .slice(0, MAX_QUERY_LENGTH);
    const limit = clampInt(dto?.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = clampInt(dto?.offset, 0, 0, MAX_OFFSET);
    const topKChunks = clampInt(
      dto?.topKChunks,
      DEFAULT_TOP_K_CHUNKS,
      1,
      MAX_TOP_K_CHUNKS,
    );

    if (!query) {
      return {
        query,
        model: this.embeddings.model,
        total: 0,
        limit,
        offset,
        tookMs: Date.now() - startedAt,
        results: [],
        topChunks: [],
      };
    }

    const queryEmbedding = await this.embeddings.embedQuery(query);
    const [{ total, hits }, topChunks] = await Promise.all([
      this.denseRepo.rankBooks(queryEmbedding, limit, offset),
      this.denseRepo.rankChunks(queryEmbedding, topKChunks),
    ]);

    return {
      query,
      model: this.embeddings.model,
      total,
      limit,
      offset,
      tookMs: Date.now() - startedAt,
      results: hits.map((h) => ({
        bookId: h.bookId,
        title: h.title ?? h.bookId,
        author: h.author,
        score: h.score,
        chapterNo: h.chapterNo,
        chunkNo: h.chunkNo,
        snippet: buildSnippet(h.content, []),
      })),
      topChunks: topChunks.map((c) => ({
        chunkId: c.chunkId,
        bookId: c.bookId,
        title: c.title ?? c.bookId,
        author: c.author,
        chapterNo: c.chapterNo,
        chunkNo: c.chunkNo,
        content: c.content,
        similarity: c.similarity,
        rank: c.rank,
      })),
    };
  }

  /**
   * Hybrid book search fusing sparse BM25 and dense semantic vector rankings
   * via Reciprocal Rank Fusion (RRF): sum(1 / (rrfK + rank_i)).
   */
  async hybridSearch(dto: HybridSearchQueryDto): Promise<HybridSearchResponse> {
    const startedAt = Date.now();
    const query = String(dto?.query ?? '')
      .trim()
      .slice(0, MAX_QUERY_LENGTH);
    const limit = clampInt(dto?.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = clampInt(dto?.offset, 0, 0, MAX_OFFSET);
    const rrfK = clampInt(dto?.rrfK, 60, 1, 1000);
    const topKChunks = clampInt(
      dto?.topKChunks,
      5,
      1,
      MAX_TOP_K_CHUNKS,
    );
    const terms = analyzeQuery(query);

    if (!query) {
      return {
        query,
        terms: [],
        model: this.embeddings.model,
        total: 0,
        limit,
        offset,
        tookMs: Date.now() - startedAt,
        results: [],
        topFusedChunks: [],
        books: [],
      };
    }

    const candidateLimit = Math.min(200, Math.max(60, (limit + offset) * 3));
    const candidateChunkLimit = Math.min(
      MAX_TOP_K_CHUNKS,
      Math.max(DEFAULT_TOP_K_CHUNKS, topKChunks * 4),
    );

    const [sparseRes, denseRes] = await Promise.all([
      (async () => {
        if (terms.length === 0) {
          return {
            termIds: [] as number[],
            hits: [],
            chunkIds: [] as string[],
          };
        }
        const termIds = [...(await this.repo.lookupTerms(terms)).values()];
        if (termIds.length === 0) {
          return { termIds, hits: [], chunkIds: [] as string[] };
        }
        const [bookResults, chunkIds] = await Promise.all([
          this.repo.rankBooks(termIds, candidateLimit, 0),
          this.repo.rankChunks(termIds, candidateChunkLimit),
        ]);
        return { termIds, hits: bookResults.hits, chunkIds };
      })(),
      (async () => {
        try {
          const queryEmbedding = await this.embeddings.embedQuery(query);
          const [bookResults, chunkHits] = await Promise.all([
            this.denseRepo.rankBooks(queryEmbedding, candidateLimit, 0),
            this.denseRepo.rankChunks(queryEmbedding, candidateChunkLimit),
          ]);
          return { hits: bookResults.hits, chunkHits };
        } catch (err) {
          this.logger.warn(
            `Dense search unavailable during hybridSearch; falling back to sparse BM25: ${err instanceof Error ? err.message : err}`,
          );
          return { hits: [], chunkHits: [] };
        }
      })(),
    ]);

    interface FusedEntry {
      bookId: string;
      title: string;
      author: string | null;
      chunkId: string;
      chapterNo: number;
      chunkNo: number;
      content: string;
      rrfScore: number;
      sparseRank?: number;
      denseRank?: number;
      matchedTerms?: number;
    }

    const byBook = new Map<string, FusedEntry>();

    sparseRes.hits.forEach((h, i) => {
      const rank = i + 1;
      byBook.set(h.bookId, {
        bookId: h.bookId,
        title: h.title ?? h.bookId,
        author: h.author,
        chunkId: h.chunkId,
        chapterNo: h.chapterNo,
        chunkNo: h.chunkNo,
        content: h.content,
        rrfScore: 1 / (rrfK + rank),
        sparseRank: rank,
        matchedTerms: h.matchedTerms,
      });
    });

    denseRes.hits.forEach((h, i) => {
      const rank = i + 1;
      const contrib = 1 / (rrfK + rank);
      const existing = byBook.get(h.bookId);
      if (existing) {
        existing.rrfScore += contrib;
        existing.denseRank = rank;
      } else {
        byBook.set(h.bookId, {
          bookId: h.bookId,
          title: h.title ?? h.bookId,
          author: h.author,
          chunkId: h.chunkId,
          chapterNo: h.chapterNo,
          chunkNo: h.chunkNo,
          content: h.content,
          rrfScore: contrib,
          denseRank: rank,
        });
      }
    });

    const denseChunkIds = denseRes.chunkHits.map((chunk) => chunk.chunkId);
    const fusedChunkIds = reciprocalRankFusion(
      sparseRes.chunkIds,
      denseChunkIds,
      rrfK,
      topKChunks,
    );
    const storedChunks = await this.denseRepo.findChunksByIds(fusedChunkIds);
    const chunksById = new Map(
      storedChunks.map((chunk) => [chunk.chunkId, chunk]),
    );
    const sparseChunkRanks = new Map(
      sparseRes.chunkIds.map((id, index) => [id, index + 1]),
    );
    const denseChunkRanks = new Map(
      denseChunkIds.map((id, index) => [id, index + 1]),
    );
    const topFusedChunks: RankedChunk[] = [];

    for (const chunkId of fusedChunkIds) {
      const chunk = chunksById.get(chunkId);
      if (!chunk) continue;

      const sparseRank = sparseChunkRanks.get(chunkId);
      const denseRank = denseChunkRanks.get(chunkId);
      topFusedChunks.push({
        chunkId: chunk.chunkId,
        bookId: chunk.bookId,
        title: chunk.title ?? undefined,
        author: chunk.author,
        chapterNo: chunk.chapterNo,
        chunkNo: chunk.chunkNo,
        content: chunk.content,
        sparseRank,
        denseRank,
        rrfScore:
          (sparseRank ? 1 / (rrfK + sparseRank) : 0) +
          (denseRank ? 1 / (rrfK + denseRank) : 0),
      });
    }

    const fused = [...byBook.values()].sort(
      (a, b) => b.rrfScore - a.rrfScore || a.bookId.localeCompare(b.bookId),
    );
    const total = fused.length;
    const pageEntries = fused.slice(offset, offset + limit);

    const spans =
      sparseRes.termIds.length > 0 && pageEntries.length > 0
        ? await this.repo.termSpans(
            pageEntries.map((e) => e.chunkId),
            sparseRes.termIds,
          )
        : new Map<string, TermSpan[]>();

    const results: HybridSearchResultItem[] = pageEntries.map((e) => ({
      bookId: e.bookId,
      title: e.title,
      author: e.author,
      score: e.rrfScore,
      sparseRank: e.sparseRank,
      denseRank: e.denseRank,
      matchedTerms: e.matchedTerms,
      chapterNo: e.chapterNo,
      chunkNo: e.chunkNo,
      snippet: buildSnippet(e.content, spans.get(e.chunkId) ?? []),
    }));

    const books: SearchResultBookCard[] = results.map((r) => ({
      bookId: r.bookId,
      title: r.title,
      author: r.author ?? 'Unknown',
      topSnippet: r.snippet.text,
      highestRrfScore: r.score,
    }));

    return {
      query,
      terms,
      model: this.embeddings.model,
      total,
      limit,
      offset,
      tookMs: Date.now() - startedAt,
      results,
      topFusedChunks,
      books,
    };
  }
}
