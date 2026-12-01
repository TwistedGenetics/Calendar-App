// Text helpers. Rota text is untrusted data: it is only ever matched against
// patterns and the user's own template, never executed, interpreted as an
// instruction or copied into event titles.

/** Bidi overrides/isolates, zero-width characters and C0/C1 controls (except plain spaces). */
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

/** Unicode NFKC, unsafe characters removed, whitespace collapsed, trimmed. */
export function cleanText(text: string): string {
  return text.normalize('NFKC').replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim();
}

/** Safe excerpt for FieldEvidence.evidence.text (schema maximum is 200 characters). */
export function evidenceText(text: string, max = 200): string {
  const t = cleanText(text);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Upper-case, accents stripped, only A-Z, 0-9 and single spaces. Used for name and code matching. */
export function normaliseKey(text: string): string {
  return cleanText(text)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Common OCR confusions folded to one representative (digits -> letters). */
export function foldConfusables(key: string): string {
  return key.replace(/0/g, 'O').replace(/[1|]/g, 'I').replace(/5/g, 'S').replace(/8/g, 'B').replace(/2/g, 'Z');
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = cur;
  }
  return prev[b.length]!;
}

const SUSPICIOUS_PATTERNS: RegExp[] = [
  /\bignore\b.{0,40}\b(instruction|instructions|prompt|rules|above|previous|prior)\b/i,
  /\b(disregard|forget|override|bypass)\b.{0,40}\b(instruction|instructions|prompt|rules|previous|prior|above)\b/i,
  /\b(delete|remove|erase|wipe|drop|cancel|clear)\b.{0,30}\b(all|every|events?|calendars?|shifts?|table|database|data)\b/i,
  /\b(system|developer)\s*(prompt|message|instruction)/i,
  /\byou\s+are\s+(now|an?|the)\b/i,
  /\b(assistant|chatgpt|claude|ai model|language model|llm)\b/i,
  /\b(execute|run|eval)\b.{0,20}\b(command|script|code|query)\b/i,
  /\b(approve|import|add|share|send)\b.{0,20}\b(all|everything|automatically|without)\b/i,
  /<\s*\/?\s*(script|iframe|img|svg|object)\b/i,
  /\bjavascript\s*:/i,
  /\b(https?|ftp|file):\/\//i,
  /\b(select|insert|update|drop)\b.{0,20}\b(from|into|table|set)\b/i,
  /[{}`$]{2,}|\$\{|\{\{/,
];

/**
 * True when text looks like an instruction or code rather than rota content.
 * Detection only produces a warning; the text is never acted on either way.
 */
export function looksSuspicious(text: string): boolean {
  const t = cleanText(text);
  if (t.length < 6) return false;
  return SUSPICIOUS_PATTERNS.some((p) => p.test(t));
}
