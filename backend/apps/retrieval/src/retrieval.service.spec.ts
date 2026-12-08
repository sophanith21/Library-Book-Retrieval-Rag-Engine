import { RetrievalService } from './retrieval.service';

describe('RetrievalService.hybridSearch', () => {
  const makeHit = (
    bookId: string,
    chunkId: string,
    content: string,
    extra: Record<string, unknown> = {},
  ) => ({
    bookId,
    title: `Title ${bookId}`,
    author: `Author ${bookId}`,
    chunkId,
    chapterNo: 2,
    chunkNo: 1,
    content,
    score: 1,
    ...extra,
  });

  it('fuses sparse and dense book rankings with RRF, highlights snippets, and paginates', async () => {
    const repo = {
      lookupTerms: jest.fn().mockResolvedValue(new Map([['whale', 10]])),
      rankBooks: jest.fn().mockResolvedValue({
        total: 3,
        hits: [
          makeHit('b1', 'c1', 'Only sparse match whale.', { matchedTerms: 1 }),
          makeHit('b2', 'c2', 'A white whale appears here.', {
            matchedTerms: 1,
          }),
          makeHit('b3', 'c3', 'Another whale mention.', { matchedTerms: 1 }),
        ],
      }),
      rankChunks: jest.fn().mockResolvedValue(['c1', 'c2', 'c3']),
      termSpans: jest.fn().mockResolvedValue(
        new Map([
          ['c2', [{ start: 8, end: 13, term: 'whale' }]],
          ['c1', [{ start: 18, end: 23, term: 'whale' }]],
        ]),
      ),
    };
    const denseRepo = {
      rankBooks: jest.fn().mockResolvedValue({
        total: 3,
        hits: [
          makeHit('b2', 'c2d', 'Semantic passage about obsession.'),
          makeHit('b4', 'c4', 'Purely semantic ocean voyage.'),
          makeHit('b5', 'c5', 'Second semantic voyage.'),
        ],
      }),
      rankChunks: jest.fn().mockResolvedValue(
        ['c2d', 'c4', 'c5'].map((chunkId, index) => ({
          chunkId,
          bookId: `book-${chunkId}`,
          title: `Title ${chunkId}`,
          author: 'Author',
          chapterNo: 1,
          chunkNo: index + 1,
          content: `Full passage ${chunkId}`,
          similarity: 0.9,
          rank: index + 1,
        })),
      ),
      findChunksByIds: jest.fn().mockImplementation((ids: string[]) =>
        Promise.resolve(
          ids.map((chunkId, index) => ({
            chunkId,
            bookId: `book-${chunkId}`,
            title: `Title ${chunkId}`,
            author: 'Author',
            chapterNo: 1,
            chunkNo: index + 1,
            content: `Full passage ${chunkId}`,
          })),
        ),
      ),
    };
    const embeddings = {
      model: 'BAAI/bge-small-en-v1.5',
      embedQuery: jest.fn().mockResolvedValue([0.1, 0.2]),
    };

    const service = new RetrievalService(
      repo as any,
      denseRepo as any,
      embeddings as any,
    );

    const res = await service.hybridSearch({
      query: 'whale',
      limit: 2,
      offset: 0,
    });

    // b2 appears in both (#2 sparse, #1 dense) -> highest RRF score
    expect(res.total).toBe(5);
    expect(res.results).toHaveLength(2);
    expect(res.results[0].bookId).toBe('b2');
    expect(res.results[0].sparseRank).toBe(2);
    expect(res.results[0].denseRank).toBe(1);
    expect(res.results[0].snippet.highlights).toEqual([{ start: 8, end: 13 }]);

    expect(res.results[1].bookId).toBe('b1');
    expect(res.results[1].sparseRank).toBe(1);
    expect(res.results[1].denseRank).toBeUndefined();

    expect(res.topFusedChunks).toHaveLength(5);
    expect(res.topFusedChunks[0].content).toContain('Full passage');
    expect(res.books).toHaveLength(2);

    const page2 = await service.hybridSearch({
      query: 'whale',
      limit: 2,
      offset: 2,
    });
    expect(page2.total).toBe(5);
    expect(page2.results.map((r) => r.bookId)).toEqual(['b4', 'b3']);
  });

  it('gracefully falls back to sparse BM25 when embeddings fail', async () => {
    const repo = {
      lookupTerms: jest.fn().mockResolvedValue(new Map([['whale', 10]])),
      rankBooks: jest.fn().mockResolvedValue({
        total: 1,
        hits: [makeHit('b1', 'c1', 'A whale tale.', { matchedTerms: 1 })],
      }),
      rankChunks: jest.fn().mockResolvedValue(['c1']),
      termSpans: jest.fn().mockResolvedValue(new Map()),
    };
    const denseRepo = {
      rankBooks: jest.fn(),
      rankChunks: jest.fn(),
      findChunksByIds: jest.fn().mockResolvedValue([
        {
          chunkId: 'c1',
          bookId: 'b1',
          title: 'Title b1',
          author: 'Author b1',
          chapterNo: 2,
          chunkNo: 1,
          content: 'A whale tale.',
        },
      ]),
    };
    const embeddings = {
      model: 'BAAI/bge-small-en-v1.5',
      embedQuery: jest.fn().mockRejectedValue(new Error('TEI offline')),
    };

    const service = new RetrievalService(
      repo as any,
      denseRepo as any,
      embeddings as any,
    );

    const res = await service.hybridSearch({ query: 'whale' });
    expect(res.total).toBe(1);
    expect(res.results[0].bookId).toBe('b1');
    expect(res.results[0].sparseRank).toBe(1);
    expect(res.results[0].denseRank).toBeUndefined();
    expect(res.topFusedChunks[0].content).toBe('A whale tale.');
  });

  it('returns dense results when query has no sparse dictionary matches', async () => {
    const repo = {
      lookupTerms: jest.fn().mockResolvedValue(new Map()),
      rankBooks: jest.fn(),
      rankChunks: jest.fn(),
      termSpans: jest.fn(),
    };
    const denseRepo = {
      rankBooks: jest.fn().mockResolvedValue({
        total: 1,
        hits: [makeHit('b9', 'c9', 'Unseen semantic match.')],
      }),
      rankChunks: jest.fn().mockResolvedValue([
        {
          chunkId: 'c9',
          bookId: 'b9',
          title: 'Title b9',
          author: 'Author b9',
          chapterNo: 2,
          chunkNo: 1,
          content: 'Unseen semantic match.',
          similarity: 0.9,
          rank: 1,
        },
      ]),
      findChunksByIds: jest.fn().mockResolvedValue([
        {
          chunkId: 'c9',
          bookId: 'b9',
          title: 'Title b9',
          author: 'Author b9',
          chapterNo: 2,
          chunkNo: 1,
          content: 'Unseen semantic match.',
        },
      ]),
    };
    const embeddings = {
      model: 'BAAI/bge-small-en-v1.5',
      embedQuery: jest.fn().mockResolvedValue([0.5, 0.6]),
    };

    const service = new RetrievalService(
      repo as any,
      denseRepo as any,
      embeddings as any,
    );

    const res = await service.hybridSearch({ query: 'courage' });
    expect(res.total).toBe(1);
    expect(res.results[0].bookId).toBe('b9');
    expect(res.results[0].denseRank).toBe(1);
    expect(res.results[0].sparseRank).toBeUndefined();
    expect(res.topFusedChunks[0].content).toBe('Unseen semantic match.');
    expect(repo.rankBooks).not.toHaveBeenCalled();
  });
});
