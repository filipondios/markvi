// Config default values. The types are generated from the Rust structs
// (`src/core/pure.rs`, `src/config/mod.rs`); see `frontend/generated`.
// Imports nothing from Node or Bun.

import type { Config } from "../generated/Config.ts";
import type { EditorOptions } from "../generated/EditorOptions.ts";
import type { LeaderBinding } from "../generated/LeaderBinding.ts";
import type { RenderExtras } from "../generated/RenderExtras.ts";
import type { VimContext } from "../generated/VimContext.ts";

export type { Config, EditorOptions, LeaderBinding, RenderExtras, VimContext };
export type { LoadedConfig } from "../generated/LoadedConfig.ts";
export type { Theme } from "../generated/Theme.ts";
export type { VimMapping } from "../generated/VimMapping.ts";

/** Leader key actions. A value starting with `:` runs that ex command. */
export const LEADER_ACTIONS = [
  "find",
  "grep",
  "recent",
  "alternate",
  "toc",
  "backlinks",
  "close",
] as const;
export type LeaderAction = (typeof LEADER_ACTIONS)[number];

export const VIM_CONTEXTS = ["normal", "insert", "visual"] as const satisfies readonly VimContext[];
export const KEYMAP_SECTIONS = ["leader", "view", ...VIM_CONTEXTS] as const;
export const CONFIG_SECTIONS = ["leader", "theme", "font", "editor", "keymap", "render"] as const;

export const DEFAULT_EDITOR: EditorOptions = {
  number: true,
  relativenumber: false,
  scrolloff: 0,
};

export const RENDER_EXTRAS = ["footnotes", "alerts", "frontmatter", "remoteimages"] as const satisfies readonly (keyof RenderExtras)[];

export const DEFAULT_LEADER_BINDINGS: readonly LeaderBinding[] = [
  { keys: ["f"], action: "find" },
  { keys: ["/"], action: "grep" },
  { keys: ["r"], action: "recent" },
  { keys: ["a"], action: "alternate" },
  { keys: ["t"], action: "toc" },
  { keys: ["b"], action: "backlinks" },
  { keys: ["x"], action: "close" },
];

/** Extras that start disabled because they open an attack surface. */
const OFF_BY_DEFAULT: readonly (keyof RenderExtras)[] = ["remoteimages"];

function defaultRenderExtras(): RenderExtras {
  const extras = {} as RenderExtras;
  for (const key of RENDER_EXTRAS) extras[key] = !OFF_BY_DEFAULT.includes(key);
  return extras;
}

export function defaultConfig(): Config {
  return {
    leader: " ",
    theme: "auto",
    font: null,
    editor: { ...DEFAULT_EDITOR },
    leaderBindings: DEFAULT_LEADER_BINDINGS.map((binding) => ({
      keys: [...binding.keys],
      action: binding.action,
    })),
    viewRemap: {},
    vimMappings: [],
    render: defaultRenderExtras(),
  };
}
