import { join, basename } from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { readDocumentSides, regenerateCommand, UnreadablePage, type ParsedDocument } from "./frontmatter.js";
import { listPages } from "./store.js";
import { sourceFrontmatter, noteFrontmatter } from "./schema.js";
import { legacySlugify, slugify } from "./paths.js";

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** The errors (also in `errors`) about pages that cannot be read as written, such as an unresolved merge conflict. */
  unreadable: string[];
}

interface Page { rel: string; title: string; body: string; links: string[]; }

function nestedMarkdownPaths(dir: string, relPrefix: string): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    walkDir(join(dir, entry.name), `${relPrefix}/${entry.name}`, found);
  }
  return found;
}

function walkDir(dir: string, relPrefix: string, acc: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${relPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      walkDir(join(dir, entry.name), rel, acc);
    } else if (entry.name.endsWith(".md")) {
      acc.push(rel);
    }
  }
}

function stripCode(text: string): string {
  return text
    .replace(/^```[\s\S]*?^```[ \t]*$/gm, "")
    .replace(/`[^`\n]+`/g, "");
}

function loadDir(root: string, sub: string, errors: string[], unreadable: string[]): Page[] {
  const out: Page[] = [];
  for (const file of listPages(join(root, sub))) {
    const rel = `${sub}/${file}`;
    let sides: ParsedDocument[];
    try {
      sides = readDocumentSides(join(root, sub, file));
    } catch (e) {
      if (!(e instanceof UnreadablePage)) throw e;
      const msg = `${rel}: ${e.problem} — ${e.remedy}`;
      errors.push(msg);
      unreadable.push(msg);
      continue;
    }
    // A conflicted page is still checked as our side has it, so links to it keep resolving.
    const parsed = sides[0]!;
    if (sides.length > 1) {
      const msg = `${rel}: unresolved merge conflict — ${regenerateCommand(parsed)}`;
      errors.push(msg);
      unreadable.push(msg);
    }
    const schema = sub === "sources" ? sourceFrontmatter : noteFrontmatter;
    const res = schema.safeParse(parsed.data);
    if (!res.success) {
      errors.push(`${rel}: invalid frontmatter — ${res.error.issues.map((i) => i.message).join("; ")}`);
    }
    const title = (parsed.data as { title?: string }).title ?? file.replace(/\.md$/, "");
    const links = [...stripCode(parsed.content).matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1]!.trim());
    out.push({ rel, title, body: parsed.content, links });
  }
  return out;
}

export function validateWiki(root: string): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  for (const sub of ["sources", "notes"]) {
    for (const rel of nestedMarkdownPaths(join(root, sub), sub)) {
      errors.push(`${rel}: nested page not supported — move to ${sub}/ root or remove`);
    }
  }

  const unreadable: string[] = [];
  const sources = loadDir(root, "sources", errors, unreadable);
  const notes = loadDir(root, "notes", errors, unreadable);
  const all = [...sources, ...notes];

  for (const p of all) {
    const filename = basename(p.rel);
    const expected = `${slugify(p.title)}.md`;
    if (filename !== expected && filename === `${legacySlugify(p.title)}.md`) {
      // Written by a pre-0.9.3 CLI: still the same page, so upgrading must not break CI.
      warnings.push(`${p.rel}: filename "${filename}" uses the old slug for "${p.title}" — run: wiki index (renames it to "${expected}")`);
    } else if (filename !== expected) {
      errors.push(`${p.rel}: filename "${filename}" does not match title "${p.title}" (expected "${expected}") — rename the file or update the title`);
    }
  }

  const slugMap = new Map<string, string[]>();
  for (const p of all) {
    const slug = slugify(p.title);
    const existing = slugMap.get(slug) ?? [];
    existing.push(p.rel);
    slugMap.set(slug, existing);
  }
  for (const [slug, rels] of slugMap) {
    if (rels.length > 1) {
      errors.push(`slug collision "${slug}": ${rels.join(", ")} — rename pages to use distinct titles`);
    }
  }

  const slugs = new Set(all.map((p) => slugify(p.title)));
  const inbound = new Set<string>();
  for (const p of all) {
    for (const link of p.links) {
      const target = slugify(link);
      if (!slugs.has(target)) {
        errors.push(`${p.rel}: broken link [[${link}]]`);
      } else {
        inbound.add(target);
      }
    }
  }
  for (const n of notes) {
    if (!inbound.has(slugify(n.title))) {
      warnings.push(`orphan note: ${n.rel} (${n.title})`);
    }
  }
  return { ok: errors.length === 0, errors, warnings, unreadable };
}
