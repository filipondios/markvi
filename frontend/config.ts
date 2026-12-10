// User configuration (`config.toml`): the server validates it and here it is only
// requested and applied. If the request fails, the app starts with the defaults.

import { defaultConfig, type Config, type LoadedConfig } from "./shared/configdefaults.ts";
import { CONFIG_URL } from "./shared/paths.ts";

export type { Config };

declare global {
  interface Window {
    /** Requests started by the index.html boot script. */
    __boot?: { t: number; r: Record<string, Promise<Response> | undefined> };
  }
}

// An early request is only good if it is collected at startup: after this time the
// response could be stale.
const EARLY_MAX_AGE = 10_000;

/** Collects (once) the request that index.html started before loading the bundle. */
export function takeEarly(url: string): Promise<Response> | undefined {
  const boot = window.__boot;
  const request = boot?.r[url];
  if (!boot || !request) return undefined;
  delete boot.r[url];
  return Date.now() - boot.t <= EARLY_MAX_AGE ? request : undefined;
}

export async function loadClientConfig(): Promise<LoadedConfig> {
  try {
    const response = await (takeEarly(CONFIG_URL) ?? fetch(CONFIG_URL, { cache: "no-store" }));
    if (!response.ok) throw new Error(`Error ${response.status}`);
    return (await response.json()) as LoadedConfig;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      config: defaultConfig(),
      warnings: [`Could not load the configuration: ${message}`],
      path: "",
      exists: false,
    };
  }
}

/** Theme and font: variables and attributes on the <html>. */
export function applyAppearance(config: Config) {
  const root = document.documentElement;
  if (config.theme === "auto") delete root.dataset.theme;
  else root.dataset.theme = config.theme;

  // The custom font comes first; if it is not installed it falls back to the default.
  if (config.font) {
    root.style.setProperty("--font-mono", `${config.font}, "Obel Mono", ui-monospace, monospace`);
  }
}

/** Dark theme right now? `auto` follows the system. */
export function isDark(config: Config, systemDark: boolean) {
  return config.theme === "dark" || (config.theme === "auto" && systemDark);
}

/** Human-readable name of a key for the which-key panel. */
export function keyLabel(key: string) {
  return key === " " ? "space" : key;
}
