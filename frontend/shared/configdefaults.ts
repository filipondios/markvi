// Config types and default values. Imports nothing from Node or Bun: the client
// (browser) shares them with the server.

export type Theme = "auto" | "light" | "dark";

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

export interface LeaderBinding {
  /** Keys that follow the leader, e.g. `["f"]`. */
  keys: string[];
  /** One of `LEADER_ACTIONS` or an ex command (`:e daily.md`). */
  action: string;
}

export const VIM_CONTEXTS = ["normal", "insert", "visual"] as const;
export type VimContext = (typeof VIM_CONTEXTS)[number];
export const KEYMAP_SECTIONS = ["leader", "view", ...VIM_CONTEXTS] as const;
export const CONFIG_SECTIONS = ["leader", "theme", "font", "editor", "keymap", "render"] as const;

export interface VimMapping {
  context: VimContext;
  lhs: string;
  rhs: string;
}

export interface EditorOptions {
  number: boolean;
  relativenumber: boolean;
  scrolloff: number;
}

export const DEFAULT_EDITOR: EditorOptions = {
  number: true,
  relativenumber: false,
  scrolloff: 0,
};

export interface Config {
  /** Leader key (value of `KeyboardEvent.key`). */
  leader: string;
  theme: Theme;
  /** CSS value of `font-family` for monospaced text, or `null` for the default one. */
  font: string | null;
  editor: EditorOptions;
  /** Leader shortcuts, already merged with the default ones. */
  leaderBindings: LeaderBinding[];
  /** Key pressed → key received by the rendered view. */
  viewRemap: Record<string, string>;
  /** Editor mappings (`Vim.map`). */
  vimMappings: VimMapping[];
  /** Optional render extras, enabled by default. */
  render: RenderExtras;
}

export interface RenderExtras {
  /** GFM footnotes (`[^1]` → reference and notes section). */
  footnotes: boolean;
  /** GitHub alerts (`> [!NOTE]`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`). */
  alerts: boolean;
  /** Leading YAML front matter (`--- … ---`): it is separated and not rendered. */
  frontmatter: boolean;
  /**
   * Load images (and other resources) from other sites. Disabled by default:
   * a third-party `.md` must not be able to make external requests (tracking, IP)
   * when opened.
   */
  remoteimages: boolean;
}

export interface LoadedConfig {
  config: Config;
  warnings: string[];
  path: string;
  exists: boolean;
}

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
