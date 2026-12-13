// Config types and default values. Everything comes from the Rust side
// (`src/core/pure.rs`, `src/config/mod.rs`) through `frontend/generated`.
// Imports nothing from Node or Bun.

import { DEFAULT_CONFIG, LEADER_ACTIONS } from "../generated/constants.ts";
import type { Config } from "../generated/Config.ts";
import type { EditorOptions } from "../generated/EditorOptions.ts";
import type { LeaderBinding } from "../generated/LeaderBinding.ts";
import type { RenderExtras } from "../generated/RenderExtras.ts";

export type { Config, EditorOptions, LeaderBinding, RenderExtras };
export { LEADER_ACTIONS };
export type { LoadedConfig } from "../generated/LoadedConfig.ts";
export type { Theme } from "../generated/Theme.ts";
export type { VimContext } from "../generated/VimContext.ts";
export type { VimMapping } from "../generated/VimMapping.ts";

export type LeaderAction = (typeof LEADER_ACTIONS)[number];

export const DEFAULT_EDITOR: EditorOptions = DEFAULT_CONFIG.editor;

/** A fresh copy of the default configuration (the caller may mutate it). */
export function defaultConfig(): Config {
  return structuredClone(DEFAULT_CONFIG);
}
