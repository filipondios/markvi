// Shared smart case: the same query must behave the same in the document,
// the file finder and the server search.

export function isCaseSensitive(query: string): boolean {
  return query !== query.toLowerCase();
}
