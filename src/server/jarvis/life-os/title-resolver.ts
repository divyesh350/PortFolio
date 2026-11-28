/**
 * @file title-resolver.ts
 * @description Resolves human titles to unique database rows for OpsAgent auto-linking.
 */

export interface TitleMatchResult<T> {
  match: T | null;
  ambiguous: boolean;
  matches: T[];
}

/**
 * Returns a single row when exactly one title matches case-insensitively; otherwise ambiguous or null.
 */
export function resolveUniqueTitleMatch<T extends { title: string }>(
  title: string,
  rows: ReadonlyArray<T>,
): TitleMatchResult<T> {
  const needle = title.trim().toLowerCase();
  if (!needle) {
    return { match: null, ambiguous: false, matches: [] };
  }
  const matches = rows.filter((r) => r.title.trim().toLowerCase() === needle);
  if (matches.length === 1) {
    return { match: matches[0]!, ambiguous: false, matches };
  }
  if (matches.length > 1) {
    return { match: null, ambiguous: true, matches };
  }
  return { match: null, ambiguous: false, matches: [] };
}

export function resolveUniqueSlugMatch<T extends { slug: string }>(
  slug: string,
  rows: ReadonlyArray<T>,
): TitleMatchResult<T> {
  const needle = slug.trim().toLowerCase();
  if (!needle) {
    return { match: null, ambiguous: false, matches: [] };
  }
  const matches = rows.filter((r) => r.slug.trim().toLowerCase() === needle);
  if (matches.length === 1) {
    return { match: matches[0]!, ambiguous: false, matches };
  }
  if (matches.length > 1) {
    return { match: null, ambiguous: true, matches };
  }
  return { match: null, ambiguous: false, matches: [] };
}
