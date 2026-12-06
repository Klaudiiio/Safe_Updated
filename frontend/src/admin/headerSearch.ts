import { useSearchParams } from 'react-router-dom';

/** The header search term (?q=) for the tab being viewed, lower-cased; '' when empty. */
export function useHeaderSearchTerm(): string {
  const [searchParams] = useSearchParams();
  return (searchParams.get('q') || '').trim().toLowerCase();
}

/** True when any text or number in the item (or one level inside it) contains the term. */
export function matchesSearch(item: unknown, term: string): boolean {
  if (!term) return true;
  const parts: string[] = [];
  const collect = (value: unknown, depth: number) => {
    if (value === null || value === undefined) return;
    if (typeof value === 'string' || typeof value === 'number') {
      parts.push(String(value));
    } else if (depth < 2 && typeof value === 'object') {
      for (const inner of Object.values(value as Record<string, unknown>)) collect(inner, depth + 1);
    }
  };
  collect(item, 0);
  return parts.join(' \u0000 ').toLowerCase().includes(term);
}
