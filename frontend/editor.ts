import { markdown } from "@codemirror/lang-markdown";
import { history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, GutterMarker, gutter, keymap } from "@codemirror/view";
import { oneDark } from "@codemirror/theme-one-dark";
import { getCM, vim, Vim } from "@replit/codemirror-vim";
import { DEFAULT_EDITOR } from "./shared/configdefaults.ts";
import { parseForce, type FileCommand, type FileCommandName } from "./excommands.ts";
import type { VimStatus } from "./vimui.ts";
import { minimalTextChange } from "./textchange.ts";

export interface EditorSession {
  view: EditorView;
  setDark(dark: boolean): void;
  setDoc(doc: string, cursor?: number): void;
  vimStatus(): VimStatus;
  destroy(): void;
}

export interface EditorExitOptions {
  save?: boolean;
  discard?: boolean;
}

export interface EditorOptions {
  onChange: (value: string) => void;
  onSave: () => Promise<boolean> | boolean;
  onExit: (options?: EditorExitOptions) => void | Promise<void>;
  onMessage: (message: string) => void;
  hasChanges: () => boolean;
  cursor: number;
  /** Screen height where the cursor line must sit on open. */
  screenY?: number;
  /** Switch tab from Normal mode (`gt` / `gT`). */
  onNextTab?: () => void;
  onPreviousTab?: () => void;
  /** File ex commands (`:e`, `:mv`, `:rm`): the application resolves them. */
  onCommand?: (command: FileCommand) => void;
}

interface SessionControls {
  command(command: FileCommand): void;
  save(): Promise<boolean> | boolean;
  exit(options?: EditorExitOptions): void | Promise<void>;
  message(message: string): void;
  hasChanges(): boolean;
  nextTab(): void;
  previousTab(): void;
  setNumber(value: boolean): void;
  setRelative(value: boolean): void;
  setScrolloff(value: number): void;
  getNumber(): boolean;
  getRelative(): boolean;
  getScrolloff(): number;
}

let active: SessionControls | undefined;
let defaultNumber = DEFAULT_EDITOR.number;
let defaultRelative = DEFAULT_EDITOR.relativenumber;
let defaultScrolloff = DEFAULT_EDITOR.scrolloff;

function numberOption(value?: boolean) {
  if (value === undefined) return active?.getNumber() ?? defaultNumber;
  defaultNumber = value;
  active?.setNumber(value);
  return value;
}

function relativeOption(value?: boolean) {
  if (value === undefined) return active?.getRelative() ?? defaultRelative;
  defaultRelative = value;
  active?.setRelative(value);
  return value;
}

function scrolloffOption(value?: number) {
  if (value === undefined) return active?.getScrolloff() ?? defaultScrolloff;
  defaultScrolloff = Math.max(0, Math.round(value));
  active?.setScrolloff(defaultScrolloff);
  return defaultScrolloff;
}

export function setEditorDefaults(defaults: {
  number?: boolean;
  relativenumber?: boolean;
  scrolloff?: number;
}) {
  if (defaults.number !== undefined) defaultNumber = defaults.number;
  if (defaults.relativenumber !== undefined) defaultRelative = defaults.relativenumber;
  if (defaults.scrolloff !== undefined) defaultScrolloff = Math.max(0, Math.round(defaults.scrolloff));
}

export interface VimMappingInput {
  context: "normal" | "insert" | "visual";
  lhs: string;
  rhs: string;
}

export function applyVimMappings(mappings: readonly VimMappingInput[]) {
  const failures: string[] = [];
  for (const { context, lhs, rhs } of mappings) {
    try {
      Vim.map(lhs, rhs, context);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failures.push(`keymap.${context}: ${JSON.stringify(lhs)} could not be mapped (${reason}).`);
    }
  }
  return failures;
}

Vim.defineOption("number", DEFAULT_EDITOR.number, "boolean", ["nu"], numberOption);
Vim.defineOption("relativenumber", DEFAULT_EDITOR.relativenumber, "boolean", ["rnu"], relativeOption);
Vim.defineOption("scrolloff", DEFAULT_EDITOR.scrolloff, "number", ["so"], scrolloffOption);

// Ex commands are global in the library; there is only one editor at a time.
// Exiting is deferred: the library still uses the editor while closing the `:` prompt.
const exitSoon = (options?: EditorExitOptions) => {
  queueMicrotask(() => void active?.exit(options));
};

Vim.defineEx("write", "w", () => {
  void active?.save();
});
Vim.defineEx("wq", "wq", () => {
  exitSoon({ save: true });
});
Vim.defineEx("xit", "x", () => {
  if (!active) return;
  exitSoon({ save: active.hasChanges() });
});
Vim.defineEx("quit", "q", (_cm, params) => {
  if (!active) return;
  if (params.argString?.trim() === "!") {
    exitSoon({ discard: true });
    return;
  }
  if (active.hasChanges()) {
    active.message("No write since last change, add ! to override");
    return;
  }
  exitSoon();
});

// Lines are wrapped: in Normal and Visual `j`/`k` move by screen
// line. With an operator (`dj`) they are still logical file lines.
for (const context of ["normal", "visual"]) {
  Vim.map("j", "gj", context);
  Vim.map("k", "gk", context);
}
Vim.map("ZZ", ":x<CR>", "normal");
Vim.map("ZQ", ":q!<CR>", "normal");

// `gt` / `gT` switch tabs from Normal mode too. Ex commands
// are global and call the active session.
// File commands: the editor only forwards them to the application, which knows
// about paths, tabs and confirmations.
function defineFileCommand(name: FileCommandName, full: string, short?: string) {
  Vim.defineEx(full, short, (_cm, params) => {
    const { force, argument } = parseForce(params.argString ?? "");
    const command: FileCommand = { name, arg: argument, force };
    // Deferred: the library still uses the editor while closing the `:` prompt.
    queueMicrotask(() => active?.command(command));
  });
}
defineFileCommand("edit", "edit", "e");
defineFileCommand("mv", "mv");
defineFileCommand("rm", "rm");
// Aliases that do not collide with the library's own ex commands. `:move` and
// `:delete` are intentionally left to Vim here: they shadow `:N` goto-line and
// the `:d` line delete. The view prompt accepts them (see excommands.ts).
defineFileCommand("mv", "rename");
defineFileCommand("rm", "remove");

Vim.defineEx("tabnext", "tabn", () => active?.nextTab());
Vim.defineEx("tabprevious", "tabp", () => active?.previousTab());
Vim.map("gt", ":tabnext<CR>", "normal");
Vim.map("gT", ":tabprevious<CR>", "normal");

class NumberMarker extends GutterMarker {
  readonly text: string;

  constructor(text: string) {
    super();
    this.text = text;
  }

  override eq(other: GutterMarker) {
    return other instanceof NumberMarker && other.text === this.text;
  }

  override toDOM() {
    return document.createTextNode(this.text);
  }
}

function numberGutter(relative: boolean) {
  return gutter({
    class: "cm-lineNumbers",
    lineMarker(view, line) {
      const number = view.state.doc.lineAt(line.from).number;
      if (!relative) return new NumberMarker(String(number));
      const current = view.state.doc.lineAt(view.state.selection.main.head).number;
      return new NumberMarker(
        number === current ? String(number) : String(Math.abs(number - current)),
      );
    },
    lineMarkerChange: (update) => update.docChanged || update.selectionSet || update.viewportChanged,
    initialSpacer: () => new NumberMarker("99"),
  });
}

function keepScrolloff(view: EditorView, lines: number) {
  if (lines <= 0) return;

  const coords = view.coordsAtPos(view.state.selection.main.head);
  if (!coords) return;

  const rect = view.scrollDOM.getBoundingClientRect();
  const margin = lines * view.defaultLineHeight;
  if (coords.top < rect.top + margin) {
    view.scrollDOM.scrollTop -= rect.top + margin - coords.top;
  } else if (coords.bottom > rect.bottom - margin) {
    view.scrollDOM.scrollTop += coords.bottom - (rect.bottom - margin);
  }
}

export function createEditor(
  parent: HTMLElement,
  initial: string,
  options: EditorOptions,
): EditorSession {
  const theme = new Compartment();
  const gutterCompartment = new Compartment();
  let number = defaultNumber;
  let relative = defaultRelative;
  let scrolloff = defaultScrolloff;
  let view: EditorView;

  const editorTheme = EditorView.theme(
    {
      "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--fg)" },
      ".cm-scroller": {
        overflow: "auto",
        fontFamily: "var(--font-mono)",
        lineHeight: "1.6",
      },
      ".cm-content": { padding: "1rem 0" },
      ".cm-gutters": { backgroundColor: "var(--surface)", color: "var(--muted)", border: "none" },
      ".cm-activeLineGutter, .cm-activeLine": {
        backgroundColor: "color-mix(in srgb, var(--surface) 70%, transparent)",
      },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--fg)" },
      "&.cm-focused": { outline: "none" },
    },
    { dark: false },
  );

  const applyGutter = () => {
    view.dispatch({
      effects: gutterCompartment.reconfigure(number ? numberGutter(relative) : []),
    });
  };

  const controls: SessionControls = {
    save: options.onSave,
    exit: options.onExit,
    message: options.onMessage,
    hasChanges: options.hasChanges,
    command: options.onCommand ?? (() => {}),
    nextTab: options.onNextTab ?? (() => {}),
    previousTab: options.onPreviousTab ?? (() => {}),
    setNumber(value) {
      number = value;
      applyGutter();
    },
    setRelative(value) {
      relative = value;
      applyGutter();
    },
    setScrolloff(value) {
      scrolloff = Math.max(0, Math.round(value));
      keepScrolloff(view, scrolloff);
    },
    getNumber: () => number,
    getRelative: () => relative,
    getScrolloff: () => scrolloff,
  };

  view = new EditorView({
    parent,
    state: EditorState.create({
      doc: initial,
      extensions: [
        // Vim must go before the other keymaps.
        vim(),
        gutterCompartment.of(number ? numberGutter(relative) : []),
        history(),
        markdown(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        keymap.of([...historyKeymap, indentWithTab]),
        drawSelection(),
        EditorView.lineWrapping,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) options.onChange(update.state.doc.toString());
          if (update.selectionSet || update.docChanged) keepScrolloff(update.view, scrolloff);
        }),
        theme.of(editorTheme),
      ],
    }),
  });

  const cursor = Math.max(0, Math.min(options.cursor, view.state.doc.length));
  view.dispatch({ selection: { anchor: cursor } });
  active = controls;
  view.focus();
  if (options.screenY !== undefined) {
    const target = options.screenY;
    const place = () => {
      if (!view.dom.isConnected) return;
      const block = view.lineBlockAt(cursor);
      const top = view.scrollDOM.getBoundingClientRect().top;
      view.scrollDOM.scrollTop = Math.max(0, block.top - (target - top));
    };
    place();
    // The first measurement estimates the height; it is corrected with the real layout.
    requestAnimationFrame(() => {
      if (!view.dom.isConnected) return;
      const coords = view.coordsAtPos(cursor);
      if (coords) view.scrollDOM.scrollTop += coords.top - target;
      else place();
    });
  }

  return {
    view,
    setDark: (dark) => {
      view.dispatch({ effects: theme.reconfigure([editorTheme, ...(dark ? [oneDark] : [])]) });
    },
    setDoc: (doc, cursor = view.state.selection.main.head) => {
      const current = view.state.doc.toString();
      if (current === doc) return;

      const position = Math.max(0, Math.min(cursor, doc.length));
      const scrollDOM = view.scrollDOM;
      const scrollTop = scrollDOM.scrollTop;
      const scrollLeft = scrollDOM.scrollLeft;
      const change = minimalTextChange(current, doc);
      view.dispatch({
        changes: change,
        selection: { anchor: position },
        scrollIntoView: false,
      });
      scrollDOM.scrollTop = scrollTop;
      scrollDOM.scrollLeft = scrollLeft;
    },
    vimStatus: () => {
      const state = getCM(view)?.state.vim;
      const macro = Vim.getVimGlobalState_().macroModeState;
      return {
        mode: state?.mode ?? "normal",
        // `status` is what the library paints in its own bar; `keyBuffer`
        // does not always keep the pending prefix.
        pending: state?.status || state?.inputState?.keyBuffer.join("") || "",
        recording: macro.isRecording ? macro.latestRegister : undefined,
      };
    },
    destroy: () => {
      if (active === controls) active = undefined;
      view.destroy();
    },
  };
}
