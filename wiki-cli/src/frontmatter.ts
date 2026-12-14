import { load, dump, JSON_SCHEMA, YAMLException } from "js-yaml";
import { readPage } from "./store.js";
import { Rejection } from "./rejection.js";

// JSON_SCHEMA stops js-yaml from coercing unquoted YYYY-MM-DD into Date objects
// (which would break the z.string() date check) and disables YAML 1.1 merge-key
// aliasing — the vector for the js-yaml quadratic-DoS advisory.
const YAML_OPTS = { schema: JSON_SCHEMA } as const;

const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;

// A whole git conflict hunk, so a lone `=======` (a setext heading) never counts.
const CONFLICT_RE = /^<{7}(?: .*)?$[\s\S]*?^={7}$[\s\S]*?^>{7}(?: .*)?$/m;

export interface ParsedDocument {
  data: Record<string, unknown>;
  content: string;
}

export function parseFrontmatter(input: string): ParsedDocument {
  const match = FRONTMATTER_RE.exec(input);
  if (!match) return { data: {}, content: input };
  const parsed = load(match[1]!, YAML_OPTS);
  const data = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  return { data, content: match[2]! };
}

export function stringifyFrontmatter(body: string, data: Record<string, unknown>): string {
  const yaml = dump(data, YAML_OPTS);
  return `---\n${yaml}---\n${body}`;
}

/**
 * A page the CLI cannot read as written, with what fixes it.
 *
 * Almost always a merge: two branches re-ingested the same source, git could not
 * merge their `source_hash` lines, and the page was committed with conflict
 * markers in its frontmatter (issues #87-#89). That is a working tree only its
 * owner can fix, so it is a rejection, never a crash to file upstream.
 */
export class UnreadablePage extends Rejection {
  constructor(
    readonly path: string,
    readonly problem: string,
    readonly remedy: string,
  ) {
    super(`${path}: ${problem} — ${remedy}`);
  }
}

/** True when the page's frontmatter holds an unresolved git conflict. Conflicts in the body parse, so they are left alone. */
export function hasConflictedFrontmatter(text: string): boolean {
  const match = FRONTMATTER_RE.exec(text);
  return CONFLICT_RE.test(match ? match[1]! : text);
}

/** The text as one side of every conflict hunk had it (diff3 base sections dropped). */
export function conflictSide(text: string, side: "ours" | "theirs"): string {
  const kept: string[] = [];
  let state: "both" | "ours" | "base" | "theirs" = "both";
  for (const line of text.split("\n")) {
    if (state === "both" && /^<{7}(?: |$)/.test(line)) state = "ours";
    else if (state === "ours" && /^\|{7}(?: |$)/.test(line)) state = "base";
    else if ((state === "ours" || state === "base") && line === "=======") state = "theirs";
    else if (state === "theirs" && /^>{7}(?: |$)/.test(line)) state = "both";
    else if (state === "both" || state === side) kept.push(line);
  }
  return kept.join("\n");
}

function tryParse(text: string): ParsedDocument | null {
  try {
    return parseFrontmatter(text);
  } catch (e) {
    if (e instanceof YAMLException) return null;
    throw e;
  }
}

/** The command that rewrites this page from scratch, which is how a conflicted page is resolved. */
export function regenerateCommand(doc: ParsedDocument | null): string {
  const d = (doc?.data ?? {}) as { type?: unknown; title?: unknown; source_path?: unknown; source?: unknown };
  if (typeof d.title !== "string") return "resolve the conflict markers, then re-run";
  if (d.type === "source" && typeof d.source_path === "string") {
    return `resolve any conflict in ${d.source_path}, then regenerate the page: wiki ingest --source ${d.source_path} --title "${d.title}"`;
  }
  if (d.type === "source") return `regenerate the page: wiki ingest --raw ${String(d.source)} --title "${d.title}"`;
  return `regenerate the page: wiki note --type ${String(d.type)} --name "${d.title}" (merged body on stdin)`;
}

/**
 * Every version of the page: one for a clean page, ours and theirs for a page
 * with conflicted frontmatter. Throws `UnreadablePage` when any version does not
 * parse.
 */
export function readDocumentSides(path: string): ParsedDocument[] {
  const text = readPage(path);
  if (hasConflictedFrontmatter(text)) {
    const sides = [conflictSide(text, "ours"), conflictSide(text, "theirs")].map(tryParse);
    if (sides[0] && sides[1]) return [sides[0], sides[1]];
    throw new UnreadablePage(path, "unresolved merge conflict", regenerateCommand(sides[0] ?? sides[1] ?? null));
  }
  const doc = tryParse(text);
  if (doc) return [doc];
  throw new UnreadablePage(
    path,
    "invalid frontmatter (the YAML between the --- lines does not parse)",
    "fix the YAML, or delete the page and regenerate it with wiki ingest or wiki note",
  );
}

/** The page, parsed. Throws `UnreadablePage` naming the file and its fix when it cannot be read as written. */
export function readDocument(path: string): ParsedDocument {
  const sides = readDocumentSides(path);
  if (sides.length > 1) throw new UnreadablePage(path, "unresolved merge conflict", regenerateCommand(sides[0]!));
  return sides[0]!;
}
