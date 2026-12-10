// HTTP client for the API. The first read of config/file/tree already came
// out of the HTML; `takeEarly` picks it up by exact URL.

import { takeEarly } from "./config.ts";

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api(url: string, init?: RequestInit): Promise<Response> {
  const response = await ((!init && takeEarly(url)) || fetch(url, init));
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(response.status, body?.error ?? `Error ${response.status}`);
  }
  return response;
}
