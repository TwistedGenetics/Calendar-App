// Finds the user's row by their template aliases. Matching is case-insensitive and
// tolerant of punctuation, initials and common OCR confusions, but never guesses:
// when two rows match equally well, no row is chosen.
import { foldConfusables, levenshtein, normaliseKey } from './text';

export interface AliasMatch {
  score: number;
  /** Plain-language reason, for the review screen. */
  how: 'exact' | 'ocr-tolerant' | 'initials' | 'near';
}

const MIN_SCORE = 0.75;

function tokensMatch(aliasTokens: string[], labelTokens: string[]): 'exact' | 'initials' | null {
  let usedInitials = false;
  let li = 0;
  for (const a of aliasTokens) {
    let found = false;
    while (li < labelTokens.length) {
      const l = labelTokens[li++]!;
      if (l === a) {
        found = true;
        break;
      }
      if ((a.length === 1 && l.startsWith(a)) || (l.length === 1 && a.startsWith(l))) {
        found = true;
        usedInitials = true;
        break;
      }
    }
    if (!found) return null;
  }
  return usedInitials ? 'initials' : 'exact';
}

export function matchAlias(label: string, alias: string): AliasMatch | null {
  const l = normaliseKey(label);
  const a = normaliseKey(alias);
  if (!l || !a) return null;
  if (l === a) return { score: 1, how: 'exact' };
  const lf = foldConfusables(l);
  const af = foldConfusables(a);
  if (lf === af) return { score: 0.9, how: 'ocr-tolerant' };
  // OCR often drops or adds the space between a name and an initial ("SAMR." for "SAM R.").
  if (lf.replace(/ /g, '') === af.replace(/ /g, '')) return { score: 0.88, how: 'ocr-tolerant' };
  const lt = lf.split(' ');
  const at = af.split(' ');
  // Alias tokens appear in order in the label (label may add e.g. a grade or role).
  const tm = tokensMatch(at, lt);
  if (tm === 'exact') return { score: 0.86, how: 'exact' };
  if (tm === 'initials') return { score: 0.8, how: 'initials' };
  // Near match: same number of tokens; short tokens (initials, "SAM") must match exactly,
  // longer ones may differ by one character. "SAM P." never matches "Sam R.".
  if (lt.length === at.length && lt.every((tok, i) => tok === at[i] || (tok.length >= 4 && at[i]!.length >= 4 && levenshtein(tok, at[i]!) <= 1))) {
    return { score: 0.76, how: 'near' };
  }
  return null;
}

export interface RowCandidate<T> {
  row: T;
  label: string;
}

export type PersonResult<T> = { kind: 'found'; row: T; score: number; how: AliasMatch['how'] } | { kind: 'none' } | { kind: 'ambiguous'; count: number };

export function findPersonRow<T>(rows: RowCandidate<T>[], aliases: string[]): PersonResult<T> {
  const scored = rows
    .map((r) => {
      let best: AliasMatch | null = null;
      for (const alias of aliases) {
        const m = matchAlias(r.label, alias);
        if (m && (!best || m.score > best.score)) best = m;
      }
      return { r, m: best };
    })
    .filter((x): x is { r: RowCandidate<T>; m: AliasMatch } => x.m !== null && x.m.score >= MIN_SCORE)
    .sort((a, b) => b.m.score - a.m.score);
  if (!scored.length) return { kind: 'none' };
  const top = scored[0]!;
  const ties = scored.filter((s) => Math.abs(s.m.score - top.m.score) < 1e-9);
  if (ties.length > 1) return { kind: 'ambiguous', count: ties.length };
  return { kind: 'found', row: top.r.row, score: top.m.score, how: top.m.how };
}
