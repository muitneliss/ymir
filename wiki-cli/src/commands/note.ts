import { existsSync, rmSync } from "node:fs";
import { readDocumentSides } from "../frontmatter.js";
import { renderNotePage } from "../pages.js";
import { writePage, readPage } from "../store.js";
import { notePath, wikiPaths } from "../paths.js";
import { adoptLegacyFile } from "../migrate-slugs.js";
import { buildIndex } from "../index-build.js";
import { appendLog } from "../wikilog.js";
import { validateWiki } from "../validate.js";
import { reindex, type ReindexRunner } from "../reindex.js";
import type { NoteTypeT } from "../schema.js";
import { Rejection } from "../rejection.js";

export interface NoteInput {
  root: string; type: NoteTypeT; name: string; body: string; today: string;
  noReindex?: boolean;
  reindexRunner?: ReindexRunner;
}

export async function runNote(i: NoteInput): Promise<string> {
  const path = notePath(i.root, i.name);
  adoptLegacyFile(path, i.name);
  const existed = existsSync(path);
  let prevSourceCount = 0;
  if (existed) {
    // Either side of a merge conflict holding this title means it is this page, and rewriting it resolves the conflict.
    const sides = readDocumentSides(path).map((d) => d.data as { title?: string; source_count?: number });
    const data = sides.find((d) => d.title === i.name);
    if (!data) {
      throw new Rejection(
        `note rejected: slug collision — "${path}" already holds "${sides[0]!.title}", cannot overwrite with "${i.name}"`,
      );
    }
    prevSourceCount = data.source_count ?? 0;
  }

  const page = await renderNotePage({
    name: i.name, type: i.type, date: i.today,
    tags: [], sourceCount: prevSourceCount, body: i.body,
  });
  const prev = existed ? readPage(path) : null;
  writePage(path, page);

  const result = validateWiki(i.root);
  // Other conflicted pages do not block this one: after a merge they are regenerated one at a time.
  const blocking = result.errors.filter((e) => !result.unreadable.includes(e));
  if (blocking.length > 0) {
    if (prev === null) rmSync(path);
    else writePage(path, prev);
    throw new Rejection(`note rejected:\n${blocking.join("\n")}`);
  }

  writePage(wikiPaths(i.root).index, buildIndex(i.root));
  appendLog(i.root, "note", i.name, i.today);
  if (!i.noReindex) reindex(i.root, i.reindexRunner);
  return path;
}
