// Ex command vocabulary for the view prompt and the editor. The alias table is
// used by the view (`:move`, `:delete`, `:rename`, ... all work there). The
// editor registers only `:e`/`:edit`, `:mv`, `:rm` plus the `:rename`/`:remove`
// aliases: `:move` and `:delete` are left to Vim there because they shadow `:N`
// goto-line and the `:d` line delete.

export const FILE_COMMANDS = ["edit", "mv", "rm"] as const;
export type FileCommandName = (typeof FILE_COMMANDS)[number];

export interface FileCommand {
  name: FileCommandName;
  /** Argument without the leading `!` or spaces. */
  arg: string;
  /** A `!` was written (e.g. `:rm!`, `:e! new`). */
  force: boolean;
}

export const EX_ALIASES: Record<string, string> = {
  e: "edit",
  edit: "edit",
  mv: "mv",
  move: "mv",
  rename: "mv",
  rm: "rm",
  delete: "rm",
  remove: "rm",
  q: "quit",
  quit: "quit",
  w: "write",
  write: "write",
  wq: "wq",
  x: "wq",
  config: "config",
};

/** `!` at the start or end of the argument (`:rm!`, `:e new!`). */
export function parseForce(raw: string): { force: boolean; argument: string } {
  const text = raw.trim();
  const leading = text.startsWith("!");
  const trailing = text.endsWith("!");
  let argument = leading ? text.slice(1).trim() : text;
  if (!leading && trailing) argument = argument.slice(0, -1).trim();
  return { force: leading || trailing, argument };
}

export interface ParsedEx {
  name: string;
  argument: string;
  force: boolean;
}

export function parseExCommand(input: string): ParsedEx | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;

  const first = trimmed.split(/\s+/, 1)[0] ?? "";
  const word = first.replace(/!$/, "").toLowerCase();
  const name = EX_ALIASES[word];
  if (!name) return undefined;

  const { force, argument } = parseForce(trimmed.slice(first.length));
  return { name, argument, force: force || first.endsWith("!") };
}
