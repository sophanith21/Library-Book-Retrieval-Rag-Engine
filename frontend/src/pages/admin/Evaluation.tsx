import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  useCompareNdcg,
  useEvaluationPool,
  useUpdateQrels,
} from "../../api/hooks";
import type { EvalPoolResponse, Qrels, RetrievalMethod } from "../../api/types";
import { EmptyState, ErrorNotice } from "../../components/ui";
import { formatNumber } from "../../lib/format";

// The search endpoints return at most 50 results per method.
const MAX_K = 50;
const METHODS: { key: RetrievalMethod; label: string }[] = [
  { key: "bm25", label: "BM25" },
  { key: "dense", label: "Dense" },
  { key: "hybrid", label: "Hybrid" },
];

// Graded relevance used by NDCG (gain = 2^grade - 1).
const GRADES = [
  { value: 3, label: "3 · Highly relevant" },
  { value: 2, label: "2 · Relevant" },
  { value: 1, label: "1 · Marginal" },
  { value: 0, label: "0 · Not relevant" },
];

type View = "pool" | RetrievalMethod;

interface PooledRow {
  chunkId: string;
  bookId: string;
  title: string;
  content: string | undefined;
  chapterNo: string;
  chunkNo: string;
  ranks: Partial<Record<RetrievalMethod, number>>;
}

/** chunkId is "bookId:chapterNo:chunkNo"; the book ID itself has no colons. */
function parseChunkId(chunkId: string) {
  const [chunkNo, chapterNo, ...book] = chunkId.split(":").reverse();
  return { bookId: book.reverse().join(":"), chapterNo, chunkNo };
}

/**
 * Hybrid rank first (1, 2, 3…). Passages hybrid didn't return go last,
 * ordered by their best BM25 or dense rank.
 */
function byHybridRank(a: PooledRow, b: PooledRow): number {
  const hybrid = (r: PooledRow) => r.ranks.hybrid ?? Infinity;
  const best = (r: PooledRow) =>
    Math.min(r.ranks.bm25 ?? Infinity, r.ranks.dense ?? Infinity);
  return hybrid(a) - hybrid(b) || best(a) - best(b);
}

function toRows(pool: EvalPoolResponse): PooledRow[] {
  return pool.pooledChunks
    .map((chunkId) => {
      const ranks: PooledRow["ranks"] = {};
      let title: string | undefined;
      for (const { key } of METHODS) {
        const i = pool.rankings[key].findIndex((c) => c.chunkId === chunkId);
        if (i >= 0) {
          ranks[key] = i + 1;
          title ??= pool.rankings[key][i].title;
        }
      }
      const parsed = parseChunkId(chunkId);
      return {
        chunkId,
        ...parsed,
        title: title ?? parsed.bookId,
        content: pool.passages?.[chunkId],
        ranks,
      };
    })
    .sort(byHybridRank);
}

export function Evaluation() {
  const [query, setQuery] = useState("");
  const [k, setK] = useState("10");
  const pool = useEvaluationPool();
  const updateQrels = useUpdateQrels();
  const ndcg = useCompareNdcg<RetrievalMethod>();
  const rows = useMemo(() => (pool.data ? toRows(pool.data) : []), [pool.data]);
  const titleById = useMemo(
    () => new Map(rows.map((r) => [r.chunkId, r.title])),
    [rows],
  );

  // "pool" lists every pooled passage (sorted by hybrid rank); a method view
  // lists only that method's top K, in its own order.
  const [view, setView] = useState<View>("pool");
  const visibleRows = useMemo(() => {
    if (view === "pool") return rows;
    return rows
      .filter((r) => r.ranks[view] !== undefined)
      .sort((a, b) => (a.ranks[view] ?? 0) - (b.ranks[view] ?? 0));
  }, [rows, view]);

  // Saved qrels (as last returned by the server) and unsaved grade edits.
  const [qrels, setQrels] = useState<Qrels>({});
  const [grades, setGrades] = useState<Record<string, number>>({});

  const changed = Object.entries(grades).filter(
    ([chunkId, grade]) => qrels[chunkId] !== grade,
  );
  const judgedCount = rows.filter(
    (r) => (grades[r.chunkId] ?? qrels[r.chunkId]) != null,
  ).length;

  // A method can be scored once every passage in its top K has a saved grade.
  const judgedFor = (method: RetrievalMethod) => {
    const ranking = pool.data?.rankings[method] ?? [];
    const judged = ranking.filter((c) => qrels[c.chunkId] != null).length;
    return { judged, total: ranking.length };
  };
  const allSaved =
    changed.length === 0 &&
    METHODS.every(({ key }) => {
      const { judged, total } = judgedFor(key);
      return total > 0 && judged === total;
    });

  // Print only the "Compare methods" report; the browser's print dialog
  // offers "Save as PDF". The suggested file name comes from the page title.
  const downloadPdf = () => {
    if (!pool.data) return;
    const previousTitle = document.title;
    const slug =
      pool.data.query
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "query";
    document.title = `ndcg-${slug}-k${pool.data.k}`;
    document.body.classList.add("print-eval-report");
    window.addEventListener(
      "afterprint",
      () => {
        document.body.classList.remove("print-eval-report");
        document.title = previousTitle;
      },
      { once: true },
    );
    window.print();
  };

  const calculateNdcg = () => {
    if (!pool.data) return;
    const { rankings, k: poolK } = pool.data;
    ndcg.mutate({
      rankings: {
        bm25: rankings.bm25.map((c) => c.chunkId),
        dense: rankings.dense.map((c) => c.chunkId),
        hybrid: rankings.hybrid.map((c) => c.chunkId),
      },
      qrels,
      k: poolK,
    });
  };

  const kNum = Number(k);
  const kValid = Number.isInteger(kNum) && kNum >= 1 && kNum <= MAX_K;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim() || !kValid) return;
    setGrades({});
    setView("pool");
    updateQrels.reset();
    ndcg.reset();
    pool.mutate(
      { query: query.trim(), k: kNum },
      { onSuccess: (data) => setQrels(data.qrels) },
    );
  };

  const submitJudgments = () => {
    updateQrels.mutate(
      { qrels, judgments: Object.fromEntries(changed) },
      {
        onSuccess: (data) => {
          setQrels(data.qrels);
          setGrades({});
          // Scores were computed from the old grades.
          ndcg.reset();
        },
      },
    );
  };

  return (
    <div className="admin-section">
      <form className="panel" onSubmit={submit}>
        <h2>Build a judgment pool</h2>
        <p className="muted small">
          Runs the query through BM25, dense and hybrid search, takes the top K
          passages from each, and pools the unique ones for relevance judgments.
        </p>
        <div className="eval-form">
          <label className="field">
            <span>Query</span>
            <input
              className="input"
              required
              placeholder="white whale"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <label className="field">
            <span>K</span>
            <input
              className="input"
              type="number"
              required
              min={1}
              max={MAX_K}
              step={1}
              value={k}
              onChange={(e) => setK(e.target.value)}
            />
          </label>
          <button
            type="submit"
            className="btn"
            disabled={!query.trim() || !kValid || pool.isPending}
          >
            {pool.isPending ? "Pooling…" : "Build pool"}
          </button>
        </div>
        {!kValid && k !== "" && (
          <p className="error-text small">
            K must be a whole number from 1 to {MAX_K}.
          </p>
        )}
      </form>

      {pool.isError && <ErrorNotice error={pool.error} />}

      {pool.data &&
        (rows.length === 0 ? (
          <EmptyState title="No passages retrieved">
            None of the three methods returned results for “{pool.data.query}”.
          </EmptyState>
        ) : (
          <>
            <p className="notice notice-ok">
              {formatNumber(pool.data.totalChunks)} unique passages pooled from
              the top {pool.data.k} of each method for “{pool.data.query}”.
            </p>
            <div
              className="segmented"
              role="group"
              aria-label="Show passages from"
            >
              {(
                [
                  { key: "pool", label: "All pooled", count: rows.length },
                  ...METHODS.map((m) => ({
                    key: m.key,
                    label: `${m.label} only`,
                    count: pool.data?.rankings[m.key].length ?? 0,
                  })),
                ] as { key: View; label: string; count: number }[]
              ).map((v) => (
                <button
                  key={v.key}
                  type="button"
                  className={view === v.key ? "active" : undefined}
                  aria-pressed={view === v.key}
                  onClick={() => setView(v.key)}
                >
                  {v.label} ({v.count})
                </button>
              ))}
            </div>

            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Passage</th>
                    {METHODS.map((m) => (
                      <th key={m.key} scope="col" className="num">
                        {m.label} rank
                      </th>
                    ))}
                    <th scope="col">Human relevance</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((r) => (
                    <tr key={r.chunkId}>
                      <td>
                        <Link
                          to={`/books/${encodeURIComponent(r.bookId)}`}
                          className="table-title"
                        >
                          {r.title}
                        </Link>
                        <div className="muted small">
                          Chapter {r.chapterNo} · passage {r.chunkNo}
                        </div>
                        <code className="small muted">{r.chunkId}</code>
                        {r.content ? (
                          <p className="eval-passage">{r.content}</p>
                        ) : (
                          <p className="muted small">
                            Passage text unavailable.
                          </p>
                        )}
                      </td>
                      {METHODS.map((m) => (
                        <td key={m.key} className="num">
                          {r.ranks[m.key] ?? "—"}
                        </td>
                      ))}
                      <td>
                        <select
                          className="input eval-grade"
                          aria-label={`Relevance of ${r.chunkId}`}
                          value={String(
                            grades[r.chunkId] ?? qrels[r.chunkId] ?? "",
                          )}
                          disabled={updateQrels.isPending}
                          onChange={(e) =>
                            setGrades({
                              ...grades,
                              [r.chunkId]: Number(e.target.value),
                            })
                          }
                        >
                          <option value="" disabled>
                            Not judged
                          </option>
                          {GRADES.map((g) => (
                            <option key={g.value} value={g.value}>
                              {g.label}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="eval-submit">
              <span className="muted small">
                {formatNumber(judgedCount)} of {formatNumber(rows.length)}{" "}
                passages judged
                {changed.length > 0 &&
                  ` · ${formatNumber(changed.length)} unsaved`}
              </span>
              <button
                type="button"
                className="btn"
                disabled={changed.length === 0 || updateQrels.isPending}
                onClick={submitJudgments}
              >
                {updateQrels.isPending ? "Submitting…" : "Submit judgments"}
              </button>
            </div>
            {updateQrels.isError && <ErrorNotice error={updateQrels.error} />}
            {updateQrels.isSuccess && changed.length === 0 && (
              <p className="notice notice-ok">{updateQrels.data.message}</p>
            )}

            <section className="panel eval-report">
              <div className="panel-head">
                <div>
                  <h2>Compare methods</h2>
                  <p className="print-only small">
                    Query “{pool.data.query}” · K = {pool.data.k} ·{" "}
                    {new Date().toLocaleString()}
                  </p>
                  <p className="muted small">
                    Scores each method&apos;s own top {pool.data.k} against the
                    same human judgments, as if it were the only search used.
                  </p>
                </div>
                <div className="actions no-print">
                  <button
                    type="button"
                    className="btn"
                    disabled={!allSaved || ndcg.isPending}
                    onClick={calculateNdcg}
                  >
                    {ndcg.isPending
                      ? "Calculating…"
                      : `Calculate NDCG@${pool.data.k}`}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={!ndcg.data}
                    title={ndcg.data ? undefined : "Calculate NDCG first"}
                    onClick={downloadPdf}
                  >
                    Download PDF
                  </button>
                </div>
              </div>
              <div className="stats">
                {METHODS.map((m) => {
                  const { judged, total } = judgedFor(m.key);
                  const score = ndcg.data?.[m.key]?.score;
                  return (
                    <div key={m.key} className="stat">
                      <div className="stat-value">
                        {score === undefined ? "—" : score.toFixed(3)}
                      </div>
                      <div className="stat-label">
                        {m.label} NDCG@{pool.data?.k}
                      </div>
                      <div className="stat-hint">
                        {judged} of {total} judged
                      </div>
                    </div>
                  );
                })}
              </div>
              {!allSaved && (
                <p className="muted small">
                  {changed.length > 0
                    ? "Submit your judgments first."
                    : "Judge every passage in all three rankings to compare them."}
                </p>
              )}
              {ndcg.isError && <ErrorNotice error={ndcg.error} />}

              {ndcg.data && (
                <div className="eval-breakdown">
                  {METHODS.map((m) => {
                    const r = ndcg.data[m.key];
                    return (
                      <div key={m.key} className="table-wrap">
                        <table className="table">
                          <caption className="eval-caption">
                            {m.label}: DCG {r.dcg.toFixed(3)} ÷ IDCG{" "}
                            {r.idcg.toFixed(3)} = {r.score.toFixed(3)}
                          </caption>
                          <thead>
                            <tr>
                              <th scope="col" className="num">
                                Rank
                              </th>
                              <th scope="col">Retrieved passage</th>
                              <th scope="col" className="num">
                                Human grade
                              </th>
                              <th scope="col" className="num">
                                Ideal grade
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {r.rankedChunkIds.map((chunkId, i) => (
                              <tr key={chunkId}>
                                <td className="num">{i + 1}</td>
                                <td>
                                  {titleById.get(chunkId) ?? chunkId}
                                  <div>
                                    <code className="small muted">
                                      {chunkId}
                                    </code>
                                  </div>
                                </td>
                                <td className="num">
                                  {r.actualRelevance[i] ?? "—"}
                                </td>
                                <td className="num">
                                  {r.idealRelevance[i] ?? "—"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        ))}
    </div>
  );
}
