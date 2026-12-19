import { useMutation } from "@tanstack/react-query";
import { api } from "./client";

// ---------------------------------------------------------------------------
// MiniLM evaluation: hybrid ranking vs all-MiniLM-L6-v2 semantic similarity
// ---------------------------------------------------------------------------

export interface MiniLmEvalRequest {
  query: string;
}

export interface MiniLmHybridResult {
  /** bookId:chapterNo:chunkNo */
  chunkId: string;
  bookId: string;
  title: string;
  hybridRank: number;
  hybridScore: number;
  sparseRank?: number;
  denseRank?: number;
  miniLmSimilarity: number;
  miniLmRank: number;
}

export interface MiniLmEvalResponse {
  model: string;
  query: string;
  k: number;
  /** In hybrid order. */
  results: MiniLmHybridResult[];
  /** Chunk IDs re-ranked by MiniLM similarity, best first. */
  miniLmRanking: string[];
  meanSimilarity: number;
  /** Spearman's rho between hybrid and MiniLM ranks; null with < 2 results. */
  rankCorrelation: number | null;
}

export function useMiniLmEvaluation() {
  return useMutation({
    mutationFn: (req: MiniLmEvalRequest) =>
      api<MiniLmEvalResponse>("/evaluation/minilm", {
        method: "POST",
        body: req,
      }),
  });
}
