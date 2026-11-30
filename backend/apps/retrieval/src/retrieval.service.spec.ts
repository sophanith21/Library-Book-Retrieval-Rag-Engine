import { RetrievalService } from './retrieval.service';

describe('RetrievalService.hybridChunkIds', () => {
  it('fuses sparse and dense chunk ids with RRF', async () => {
    const repo = {
      lookupTerms: jest.fn().mockResolvedValue(new Map([['whale', 1]])),
      rankChunks: jest.fn().mockResolvedValue(['a', 'b', 'c']),
    };
    const denseRepo = {
      rankBooks: jest.fn().mockResolvedValue({ total: 0, hits: [] }),
      rankChunks: jest.fn().mockResolvedValue(
        ['b', 'd', 'a'].map((id, i) => ({
          chunkId: id,
          bookId: 'book1',
          title: null,
          author: null,
          chapterNo: 1,
          chunkNo: i,
          content: '',
          similarity: 0.9,
          rank: i + 1,
        })),
      ),
    };
    const embeddings = {
      model: 'test-model',
      embedQuery: jest.fn().mockResolvedValue([0.1, 0.2]),
    };

    const service = new RetrievalService(
      repo as any,
      denseRepo as any,
      embeddings as any,
    );

    const result = await service.hybridChunkIds({ query: 'white whale' } as any);

    expect(result).toEqual(['b', 'a', 'd', 'c']);
  });
});