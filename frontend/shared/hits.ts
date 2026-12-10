// Search response format shared by server and client. Without Node or DOM
// imports: the browser also consumes it.

export interface SearchHit {
  path: string;
  /** Line of the file, starting at 1. */
  line: number;
  /** Text of the line, without indentation and trimmed around the match. */
  text: string;
  /** `[from, to)` ranges of the matches inside `text`. */
  matches: [number, number][];
}

export interface SearchResults {
  results: SearchHit[];
  /** There are more matches than are returned. */
  truncated: boolean;
}
