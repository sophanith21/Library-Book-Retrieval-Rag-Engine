import { useMemo, useState, type FormEvent } from "react";
import { useMiniLmEvaluation, type MiniLmHybridResult } from "../../api/minilm";
import { EmptyState, ErrorNotice } from "../../components/ui";
import { formatNumber } from "../../lib/format";

/** How the two rankings agree, read as plain language. */
function describeCorrelation(rho: number | null): string {
  if (rho === null) return "Needs at least 2 results";
  if (rho >= 0.7) return "Strong agreement";
  if (rho >= 0.3) return "Moderate agreement";
  if (rho > -0.3) return "Little agreement";
  return "Rankings disagree";
}

export function MiniLmEvaluation() {
  const [query, setQuery] = useState("");
  const evaluation = useMiniLmEvaluation();
  const [evaluatedAt, setEvaluatedAt] = useState<Date | null>(null);
  const data = evaluation.data;

  const byChunkId = useMemo(
    () => new Map((data?.results ?? []).map((r) => [r.chunkId, r])),
    [data],
  );
  const miniLmOrder = useMemo(
    () =>
      (data?.miniLmRanking ?? [])
        .map((id) => byChunkId.get(id))
        .filter((r): r is MiniLmHybridResult => r !== undefined),
    [data, byChunkId],
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    evaluation.mutate(
      { query: query.trim() },
      { onSuccess: () => setEvaluatedAt(new Date()) },
    );
  };

  // Same approach as the ground-truth report: print only the report panel;
  // the browser's print dialog offers "Save as PDF".
  const downloadPdf = () => {
    if (!data) return;
    const previousTitle = document.title;
    const slug =
      data.query
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "query";
    document.title = `minilm-vs-hybrid-${slug}-k${data.k}`;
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

  return (
    <div className="admin-section">
      <form className="panel" onSubmit={submit}>
        <h2>MiniLM evaluation</h2>
        <p className="muted small">
          Runs the query through hybrid search, then scores each returned
          passage with an independent model (all-MiniLM-L6-v2) and compares the
          two rankings. No human judgments needed.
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
          <span />
          <button
            type="submit"
            className="btn"
            disabled={!query.trim() || evaluation.isPending}
          >
            {evaluation.isPending ? "Evaluating…" : "Evaluate"}
          </button>
        </div>
      </form>

      {evaluation.isError && <ErrorNotice error={evaluation.error} />}

      {data &&
        (data.results.length === 0 ? (
          <EmptyState title="No passages retrieved">
            Hybrid search returned no results for “{data.query}”.
          </EmptyState>
        ) : (
          <section className="panel eval-report">
            <div className="panel-head">
              <div>
                <h2>Hybrid vs MiniLM ranking</h2>
                <p className="print-only small">
                  Query “{data.query}” · top {data.k} hybrid results ·{" "}
                  {data.model}
                  {evaluatedAt && ` · ${evaluatedAt.toLocaleString()}`}
                </p>
                <p className="muted small">
                  Hybrid&apos;s top {formatNumber(data.results.length)} passages
                  for “{data.query}”, re-ranked by MiniLM cosine similarity to
                  the query.
                </p>
              </div>
              <div className="actions no-print">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={downloadPdf}
                >
                  Download PDF
                </button>
              </div>
            </div>

            <div className="stats">
              <div className="stat">
                <div className="stat-value">
                  {data.rankCorrelation === null
                    ? "—"
                    : data.rankCorrelation.toFixed(3)}
                </div>
                <div className="stat-label">Rank correlation (Spearman)</div>
                <div className="stat-hint">
                  {describeCorrelation(data.rankCorrelation)}
                </div>
              </div>
            </div>

            <div className="eval-breakdown">
              <div className="table-wrap">
                <table className="table">
                  <caption className="eval-caption">Hybrid ranking</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="num">
                        Rank
                      </th>
                      <th scope="col">Passage</th>
                      <th scope="col" className="num">
                        RRF score
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.results.map((r) => (
                      <tr key={r.chunkId}>
                        <td className="num">{r.hybridRank}</td>
                        <td>
                          {r.title}
                          <div>
                            <code className="small muted">{r.chunkId}</code>
                          </div>
                        </td>
                        <td className="num">{r.hybridScore.toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="table-wrap">
                <table className="table">
                  <caption className="eval-caption">MiniLM ranking</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="num">
                        Rank
                      </th>
                      <th scope="col">Passage</th>
                      <th scope="col" className="num">
                        Similarity
                      </th>
                      <th scope="col" className="num">
                        Hybrid rank
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {miniLmOrder.map((r) => (
                      <tr key={r.chunkId}>
                        <td className="num">{r.miniLmRank}</td>
                        <td>
                          {r.title}
                          <div>
                            <code className="small muted">{r.chunkId}</code>
                          </div>
                        </td>
                        <td className="num">{r.miniLmSimilarity.toFixed(3)}</td>
                        <td className="num">{r.hybridRank}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        ))}
    </div>
  );
}
