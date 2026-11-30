import { reciprocalRankFusion } from './rrf';

describe('reciprocalRankFusion', () => {
  it('ranks chunks found in both lists highest', () => {
    const result = reciprocalRankFusion(['a', 'b', 'c'], ['b', 'd', 'a']);
    expect(result).toEqual(['b', 'a', 'd', 'c']);
  });

  it('handles an empty list', () => {
    expect(reciprocalRankFusion([], ['x', 'y'])).toEqual(['x', 'y']);
  });

  it('respects topN', () => {
    expect(reciprocalRankFusion(['a', 'b', 'c'], ['d', 'e', 'f'], 60, 2)).toHaveLength(2);
  });
});