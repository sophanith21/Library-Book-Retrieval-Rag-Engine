// Mirrors backend/libs/contracts/src/index.ts (the frontend can't import it
// directly). Keep the two in sync when the API changes.

export type Role = "student" | "admin";

export interface AuthUser {
  id: string;
  email: string;
  role: Role;
}

export interface AuthResponse {
  accessToken: string;
  user: AuthUser;
}

export interface Book {
  id: string;
  title: string;
  author: string;
  categories: string[];
  publishedDate: string | null;
  description: string | null;
  coverUrl: string | null;
  hasFile: boolean;
  createdAt: string;
  updatedAt: string;
}

export type BookSort = "title" | "author" | "newest";

export interface BookListResponse {
  total: number;
  limit: number;
  offset: number;
  items: Book[];
}

export interface CategoryCount {
  name: string;
  count: number;
}

export interface BookFileUrl {
  url: string;
  expiresIn: number;
  filename: string;
}

export interface ReaderChapterSummary {
  chapterNo: number;
  title: string;
}

export interface ReaderChapterContent {
  chapterNo: number;
  title: string;
  paragraphs: string[];
}

export interface BookReadResponse {
  bookId: string;
  title: string;
  author: string;
  totalChapters: number;
  chapters: ReaderChapterSummary[];
  chapter: ReaderChapterContent;
}

export interface BookPatch {
  title?: string;
  author?: string;
  categories?: string[];
  publishedDate?: string | null;
  description?: string | null;
}

export interface UploadBookResponse {
  book: Book;
  chapterCount: number;
  chunkCount: number;
  indexingQueued: boolean;
}

export interface HighlightSpan {
  start: number;
  end: number;
}

export interface Snippet {
  text: string;
  highlights: HighlightSpan[];
}

export interface SearchHit {
  bookId: string;
  title: string;
  author: string | null;
  coverUrl?: string | null;
  score: number;
  sparseRank?: number;
  denseRank?: number;
  matchedTerms?: number;
  chapterNo: number;
  chunkNo: number;
  snippet: Snippet;
}

export interface SearchResponse {
  query: string;
  /** Stemmed terms actually searched */
  terms?: string[];
  /** Embedding model used for semantic ranking */
  model?: string;
  total: number;
  limit: number;
  offset: number;
  tookMs: number;
  results: SearchHit[];
}

export type IndexState =
  "pending" | "indexing" | "done" | "failed" | "not_found";

export interface BookIndexStatus {
  bookId: string;
  status: IndexState;
  chunkCount: number;
  tokenCount: number;
  error?: string | null;
  indexedAt?: string | null;
}

export interface IndexStats {
  totalChunks: number;
  totalBooks: number;
  dirtyBooks: number;
  totalTerms: number;
  avgChunkLen: number;
  updatedAt: string;
}

export interface EmbedResponse {
  bookId?: string;
  model: string;
  dimensions: number;
  embeddedChunks: number;
  remainingChunks: number;
  tookMs: number;
}

// ---------------------------------------------------------------------------
// RAG answer (POST /rag/ask)
// ---------------------------------------------------------------------------

export interface Citation {
  chunkId?: string;
  bookId: string;
  title?: string;
  author?: string;
  chapterNo?: number;
  pageNo?: number;
  quoteSnippet: string;
}

export interface RagAnswer {
  overview: string;
  citations: Citation[];
}

// ---------------------------------------------------------------------------
// Evaluation (pooling for relevance judgments)
// ---------------------------------------------------------------------------

export type RetrievalMethod = "bm25" | "dense" | "hybrid";

/** chunkId is "bookId:chapterNo:chunkNo" */
export interface EvalRetrievedChunk {
  chunkId: string;
  bookId: string;
  title: string;
}

export interface EvalPoolRequest {
  query: string;
  k: number;
}

export interface EvalPoolResponse {
  query: string;
  k: number;
  /** Top-K ranking returned by each retrieval method */
  rankings: Record<RetrievalMethod, EvalRetrievedChunk[]>;
  /** Unique chunk IDs across all three rankings */
  pooledChunks: string[];
  /** Full text of each pooled chunk (chunkId -> text) */
  passages: Record<string, string>;
  totalChunks: number;
  /** Empty qrels to fill with relevance grades (0–3) */
  qrels: Qrels;
}

export type Qrels = Record<string, number | null>;

export interface EvalUpdateQrelsRequest {
  /** Current qrels (chunkId -> grade or null) */
  qrels: Qrels;
  /** Grades to apply, 0 (not relevant) to 3 (highly relevant) */
  judgments: Record<string, number>;
}

export interface EvalUpdateQrelsResponse {
  message: string;
  qrels: Qrels;
}

export interface EvalNdcgRequest {
  /** Chunk IDs in the order the method ranked them */
  rankedChunkIds: string[];
  qrels: Qrels;
  k: number;
}

export interface EvalNdcgResponse {
  metric: string;
  score: number;
  dcg: number;
  idcg: number;
  /** The method's top K chunk IDs, in its order */
  rankedChunkIds: string[];
  /** Human grades in the method's order */
  actualRelevance: number[];
  /** The grades sorted best-first (the ranking IDCG uses) */
  idealRelevance: number[];
}
