import { existsSync, rmSync } from "node:fs";
import { renderSourcePage } from "../pages.js";
import { readDocumentSides } from "../frontmatter.js";
import { writePage, readPage } from "../store.js";
import { sourcePath, wikiPaths } from "../paths.js";
import { adoptLegacyFile } from "../migrate-slugs.js";
import { buildIndex } from "../index-build.js";
import { appendLog } from "../wikilog.js";
import { validateWiki } from "../validate.js";
import { reindex, type ReindexRunner } from "../reindex.js";
import { Rejection } from "../rejection.js";

export interface IngestInput {
  root: string;
  raw: string;
  title: string;
  body: string;
  today: string;
  sourcePath?: string;
  sourceHash?: string;
  noReindex?: boolean;
  reindexRunner?: ReindexRunner;
}

export async function runIngest(i: IngestInput): Promise<string> {
  const page = await renderSourcePage({
    title: i.title,
    source: i.raw,
    date: i.today,
    tags: [],
    body: i.body,
    sourcePath: i.sourcePath,
    sourceHash: i.sourceHash,
  });
  const path = sourcePath(i.root, i.title);
  adoptLegacyFile(path, i.title);
  if (existsSync(path)) {
    // Either side of a merge conflict holding this title means it is this page, and rewriting it resolves the conflict.
    const titles = readDocumentSides(path).map((d) => (d.data as { title?: string }).title);
    const existingTitle = titles[0];
    if (!titles.includes(i.title)) {
      throw new Rejection(
        `ingest rejected: slug collision — "${path}" already holds "${existingTitle}", cannot overwrite with "${i.title}"`,
      );
    }
  }
  const prev = existsSync(path) ? readPage(path) : null;
  writePage(path, page);

  const result = validateWiki(i.root);
  // Other conflicted pages do not block this one: after a merge they are regenerated one at a time.
  const blocking = result.errors.filter((e) => !result.unreadable.includes(e));
  if (blocking.length > 0) {
    if (prev === null) rmSync(path);
    else writePage(path, prev);
    throw new Rejection(`ingest rejected:\n${blocking.join("\n")}`);
  }

  writePage(wikiPaths(i.root).index, buildIndex(i.root));
  appendLog(i.root, "ingest", i.title, i.today);
  if (!i.noReindex) reindex(i.root, i.reindexRunner);
  return path;
}
