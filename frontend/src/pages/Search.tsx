import { Link, useSearchParams } from "react-router-dom";
import { useSearch } from "../api/hooks";
import { Cover } from "../components/Cover";
import { RagAnswerPanel } from "../components/RagAnswerPanel";
import {
  EmptyState,
  ErrorNotice,
  Pagination,
  Spinner,
  SnippetText,
} from "../components/ui";
import { formatNumber } from "../lib/format";

const PAGE_SIZE = 10;

export function Search() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const offset = Number(params.get("offset") ?? 0) || 0;
  const search = useSearch(q, offset, PAGE_SIZE);

  const setOffset = (nextOffset: number) => {
    const next = new URLSearchParams(params);
    if (nextOffset) next.set("offset", String(nextOffset));
    else next.delete("offset");
    setParams(next);
  };

  return (
    <div className="page page-narrow">
      <header className="search-header">
        <h1>{q ? <>Results for “{q}”</> : "Search the library"}</h1>
        <p className="muted small">
          Combined keyword &amp; semantic search (RRF)
        </p>
      </header>

      {!q ? (
        <EmptyState title="Type a question or a phrase in the search box">
          Try “white whale”, “a letter from home”, or “what is courage?”
        </EmptyState>
      ) : search.isPending ? (
        <Spinner label="Searching" />
      ) : search.isError ? (
        <ErrorNotice
          error={search.error}
          onRetry={() => void search.refetch()}
        />
      ) : search.data.results.length === 0 ? (
        <EmptyState title="No matching passages">
          No book matched your query. Try different keywords or rephrasing your
          question.
        </EmptyState>
      ) : (
        <>
          {offset === 0 && <RagAnswerPanel query={q} />}
          <p className="muted small result-count">
            {formatNumber(search.data.total)}{" "}
            {search.data.total === 1 ? "book" : "books"} · {search.data.tookMs}{" "}
            ms
          </p>
          <ol className={`results${search.isPlaceholderData ? " stale" : ""}`}>
            {search.data.results.map((hit) => {
              const sources: string[] = [];
              if (hit.sparseRank) sources.push(`keyword #${hit.sparseRank}`);
              if (hit.denseRank) sources.push(`semantic #${hit.denseRank}`);
              return (
                <li
                  key={`${hit.bookId}-${hit.chapterNo}-${hit.chunkNo}`}
                  className="result"
                >
                  <div className="result-body">
                    <div className="result-head">
                      <Link
                        to={`/books/${encodeURIComponent(hit.bookId)}`}
                        className="result-title"
                      >
                        {hit.title}
                      </Link>
                      {hit.author && (
                        <span className="muted"> · {hit.author}</span>
                      )}
                    </div>
                    <SnippetText snippet={hit.snippet} />
                    <div className="result-meta muted small">
                      <Link
                        to={`/books/${encodeURIComponent(hit.bookId)}/read?chapter=${hit.chapterNo}`}
                      >
                        Read chapter {hit.chapterNo}
                      </Link>
                      {sources.length > 0 && <> · {sources.join(" · ")}</>}
                    </div>
                  </div>
                  <Link
                    to={`/books/${encodeURIComponent(hit.bookId)}`}
                    className="result-cover-link"
                    aria-label={`Open ${hit.title}`}
                  >
                    <Cover
                      title={hit.title}
                      author={hit.author}
                      url={hit.coverUrl ?? null}
                      size="md"
                    />
                  </Link>
                </li>
              );
            })}
          </ol>
          <Pagination
            total={search.data.total}
            limit={PAGE_SIZE}
            offset={offset}
            onChange={(o) => {
              setOffset(o);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          />
        </>
      )}
    </div>
  );
}
