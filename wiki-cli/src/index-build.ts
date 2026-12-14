import { join } from "node:path";
import { readDocumentSides, UnreadablePage } from "./frontmatter.js";
import { listPages } from "./store.js";

// The index lists files, so a page it cannot parse is still listed; `validate` reports why.
function titleOf(path: string): string | undefined {
  try {
    return (readDocumentSides(path)[0]!.data as { title?: string }).title;
  } catch (e) {
    if (e instanceof UnreadablePage) return undefined;
    throw e;
  }
}

function entries(root: string, sub: string): string[] {
  return listPages(join(root, sub))
    .sort()
    .map((file) => {
      const title = titleOf(join(root, sub, file)) ?? file.replace(/\.md$/, "");
      return `- [${title}](${sub}/${file})`;
    });
}

export function buildIndex(root: string): string {
  const sources = entries(root, "sources");
  const notes = entries(root, "notes");
  const lines = ["# Wiki Index", ""];
  lines.push("## Sources", "");
  lines.push(...(sources.length ? sources : ["_none yet_"]), "");
  lines.push("## Notes", "");
  lines.push(...(notes.length ? notes : ["_none yet_"]), "");
  return lines.join("\n") + "\n";
}
