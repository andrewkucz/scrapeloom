/**
 * The definition reference (`docs/definitions.md`), split into sections for
 * the AI: the core is always in its prompt, the rest it reads on demand.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface Section {
  level: number;
  title: string;
  key: string;
  /** The section's own text, without its subsections. */
  own: string;
}

/** Read up front: what nearly every definition needs. */
const CORE = new Set([
  "",
  "top level",
  "inputs",
  "running with a url",
  "output",
  "sources",
  "json",
  "html",
  "embedded-json",
  "requests",
  "pagination",
  "extractors",
  "kinds",
  "modifiers (any kind)",
  "css",
  "jsonata",
  "data references (from)",
  "missing values",
  "execution order and semantics",
  "writing definitions in yaml",
]);

const keyOf = (title: string) => title.replaceAll("`", "").trim().toLowerCase();

function candidates(): string[] {
  const configured = process.env.SCRAPE_WEAVER_DOCS;
  return [
    ...(configured ? [configured] : []),
    // The Docker image copies it next to server/.
    fileURLToPath(new URL("../../docs/definitions.md", import.meta.url)),
    // The repository.
    fileURLToPath(new URL("../../../../docs/definitions.md", import.meta.url)),
  ];
}

let loaded: Section[] | null = null;

function sections(): Section[] {
  if (loaded) return loaded;
  const path = candidates().find((file) => existsSync(file));
  if (!path) {
    throw new Error(
      "docs/definitions.md was not found. Set SCRAPE_WEAVER_DOCS to its path to use AI generation.",
    );
  }
  const list: Section[] = [{ level: 1, title: "Definition reference", key: "", own: "" }];
  let fenced = false;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^(#{2,4}) (.+)$/.exec(line);
    if (heading) {
      const title = heading[2]!.trim();
      list.push({ level: heading[1]!.length, title, key: keyOf(title), own: `${line}\n` });
    } else {
      list.at(-1)!.own += `${line}\n`;
    }
  }
  return (loaded = list);
}

/** The core of the reference, for the system prompt. */
export function coreReference(): string {
  return sections()
    .filter((section) => CORE.has(section.key))
    .map((section) => section.own.trim())
    .join("\n\n");
}

/** The other sections, with their sizes, for the model to choose from. */
export function otherSections(): { title: string; chars: number }[] {
  return sections()
    .filter((section) => !CORE.has(section.key))
    .map((section) => ({ title: section.title.replaceAll("`", ""), chars: section.own.length }));
}

/** A section with its subsections, by title (case and backticks ignored). */
export function readSection(title: string): string | null {
  const list = sections();
  const wanted = keyOf(title).replace(/^#+\s*/, "");
  const start = list.findIndex((section) => section.key === wanted && section.key !== "");
  if (start === -1) return null;
  const level = list[start]!.level;
  let text = list[start]!.own;
  for (const section of list.slice(start + 1)) {
    if (section.level <= level) break;
    text += section.own;
  }
  return text.trim();
}
