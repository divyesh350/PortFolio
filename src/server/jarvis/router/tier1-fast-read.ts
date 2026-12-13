/**
 * TypeScript mirror of Tier-1 fast read bail-out heuristics (full reads hit FastAPI path).
 */

const ANALYTICAL_RE =
  /\b(why|compare|suggest|plan|analyze|analysis|because|recommend)\b/i;
const MUTATION_RE =
  /\b(add|log|mark|reschedule|create|update|delete|remove|void|approve|confirm)\b/i;
const MULTI_CLAUSE_RE = /\b(and|also|then)\b|(?<!\d),(?!\d)|[;+&]/i;

const BRIEF_RE =
  /\b(?:morning\s+)?(?:daily\s+)?brief(?:ing)?\b|read(?:\s+me)?\s+(?:today'?s?\s+)?brief\b/i;

export function shouldBailTier1FastRead(clean: string): boolean {
  if (!clean.trim()) return true;
  if (ANALYTICAL_RE.test(clean)) return true;
  if (MUTATION_RE.test(clean)) return true;
  if (MULTI_CLAUSE_RE.test(clean)) return true;
  return false;
}

export function matchesTier1BriefIntent(clean: string): boolean {
  return BRIEF_RE.test(clean) && !shouldBailTier1FastRead(clean);
}
