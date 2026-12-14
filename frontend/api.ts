// HTTP client for the API. The first read of config/file/tree already came
// out of the HTML; `takeEarly` picks it up by exact URL.

import { takeEarly } from "./config.ts";
import type { ErrorBody } from "./generated/ErrorBody.ts";
import type { ErrorCode } from "./generated/ErrorCode.ts";
import type { ResolveRequest } from "./generated/ResolveRequest.ts";
import type { ResolveResponse } from "./generated/ResolveResponse.ts";
import type { SearchResults } from "./generated/SearchResults.ts";
import type { TreeResponse } from "./generated/TreeResponse.ts";
import { BACKLINKS_URL, RESOLVE_URL, SEARCH_URL, TREE_URL } from "./shared/paths.ts";

export class ApiError extends Error {
  readonly status: number;
  /** Machine-readable reason sent by the server, when there is one. */
  readonly code: ErrorCode | undefined;

  constructor(status: number, message: string, code?: ErrorCode) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api(url: string, init?: RequestInit): Promise<Response> {
  const response = await ((!init && takeEarly(url)) || fetch(url, init));
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ErrorBody | null;
    throw new ApiError(response.status, body?.error ?? `Error ${response.status}`, body?.code);
  }
  return response;
}

// Typed endpoints. The response types come from the Rust structs
// (`frontend/generated`); this is the only place that trusts the shape of the JSON.

/** Markdown files under the root, as relative paths. */
export async function getTree(): Promise<string[]> {
  const body = (await (await api(TREE_URL)).json()) as TreeResponse;
  return body.files;
}

export async function searchMarkdown(query: string, signal?: AbortSignal): Promise<SearchResults> {
  const response = await api(`${SEARCH_URL}?q=${encodeURIComponent(query)}`, { signal });
  return (await response.json()) as SearchResults;
}

export async function getBacklinks(path: string): Promise<SearchResults> {
  const response = await api(`${BACKLINKS_URL}?path=${encodeURIComponent(path)}`);
  return (await response.json()) as SearchResults;
}

/** Files that the `[[wiki]]` targets written in `from` point to (`null`: it does not exist). */
export async function resolveWikiTargets(
  from: string,
  targets: readonly string[],
): Promise<(string | null)[]> {
  const request: ResolveRequest = {
    from,
    links: targets.map((target) => ({ kind: "wiki", target })),
  };
  const response = await api(RESOLVE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  return ((await response.json()) as ResolveResponse).resolved;
}
