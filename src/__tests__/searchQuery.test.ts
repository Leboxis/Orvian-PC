import { describe, expect, it } from 'vitest';
import {
  matchesSearchQuery,
  parseSearchQuery,
  scoreSearchResult,
} from '../lib/searchQuery';

describe('searchQuery multi-word & operators', () => {
  it('matches multi-word AND in any order ignoring accents and separators', () => {
    const q = parseSearchQuery('ete 2026 kayla');
    expect(matchesSearchQuery('Kayla_Été-2026_final.mp4', q)).toBe(true);
    expect(matchesSearchQuery('Kayla_2025.mp4', q)).toBe(false);
    expect(q.branches[0].fallbackToken).toBe('kayla');
  });

  it('extracts known extensions when combined with terms and supports dot extensions', () => {
    const q1 = parseSearchQuery('kayla mp4');
    expect(q1.extensions).toEqual(['mp4']);
    expect(q1.branches[0].apiQuery).toBe('kayla');
    expect(matchesSearchQuery('dr kayla.mp4', q1)).toBe(true);
    expect(matchesSearchQuery('dr kayla.jpg', q1)).toBe(false);

    const q2 = parseSearchQuery('.pdf');
    expect(q2.extensions).toEqual(['pdf']);
    expect(q2.branches[0].apiQuery).toBe('');
    expect(matchesSearchQuery('facture.pdf', q2)).toBe(true);
  });

  it('supports quoted exact phrases, -exclude, OR branches, and relevance ranking', () => {
    const q = parseSearchQuery('"kayla jane" -trailer | bree');
    expect(matchesSearchQuery('bedtime with kayla jane.mp4', q)).toBe(true);
    expect(matchesSearchQuery('kayla jane trailer.mp4', q)).toBe(false);
    expect(matchesSearchQuery('jane kayla.mp4', q)).toBe(false);
    expect(matchesSearchQuery('bree daniels.mp4', q)).toBe(true);

    const rankQ = parseSearchQuery('kayla jane');
    const exactScore = scoreSearchResult('kayla jane.mp4', rankQ);
    const scatteredScore = scoreSearchResult('something kayla other jane.mp4', rankQ);
    expect(exactScore).toBeGreaterThan(scatteredScore);
  });

  it('scopes extensions to each OR branch instead of sharing them globally', () => {
    const q = parseSearchQuery('foo mp4 | bar jpg');
    expect(q.branches[0].extensions).toEqual(['mp4']);
    expect(q.branches[1].extensions).toEqual(['jpg']);
    expect(matchesSearchQuery('foo.mp4', q)).toBe(true);
    expect(matchesSearchQuery('bar.jpg', q)).toBe(true);
    expect(matchesSearchQuery('foo.jpg', q)).toBe(false);
    expect(matchesSearchQuery('bar.mp4', q)).toBe(false);

    const q2 = parseSearchQuery('foo .mp4 | bar');
    expect(q2.branches[0].extensions).toEqual(['mp4']);
    expect(q2.branches[1].extensions).toEqual([]);
    expect(matchesSearchQuery('foo.mp4', q2)).toBe(true);
    expect(matchesSearchQuery('foo.jpg', q2)).toBe(false);
    expect(matchesSearchQuery('bar.jpg', q2)).toBe(true);
  });
});
