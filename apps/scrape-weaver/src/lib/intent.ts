/**
 * Ranking suggestions by what the user said they want ("the latest posts",
 * "product prices"): a small keyword match over each suggestion's title,
 * description, output field names and values. Deterministic and instant;
 * the AI generator handles anything this can't.
 */

const STOP = new Set(
  "a an and all any are as at be by can do each every for from get give grab i in into is it its just latest list me most my new newest of on or out page pull recent scrape show site some that the their them these this to top want with".split(
    " ",
  ),
);

/** Words that mean the same thing on web pages. */
const SYNONYMS: Record<string, string[]> = {
  post: ["article", "story", "entry", "item", "blogposting", "newsarticle"],
  article: ["post", "story", "entry", "blogposting", "newsarticle"],
  story: ["post", "article", "item"],
  product: ["item", "offer", "sku"],
  price: ["offer", "cost", "amount"],
  comment: ["reply", "discussion"],
  event: ["calendar", "vevent", "date"],
  job: ["jobposting", "position", "vacancy"],
  author: ["creator", "byline", "person"],
  image: ["photo", "picture", "thumbnail", "img"],
  link: ["url", "href"],
  title: ["name", "headline"],
  review: ["rating"],
  recipe: ["ingredient"],
};

/** A crude English stemmer: plurals and -ing, enough to match "posts" with "post". */
function stem(word: string): string {
  const w = word.replace(/[^a-z0-9]/g, "");
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(?:sses|xes|zes|ches|shes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  if (w.length > 6 && w.endsWith("ing")) return w.slice(0, -3);
  return w;
}

/** The meaningful words of an intent, stemmed, each with its synonyms. */
export function intentTerms(intent: string): { word: string; forms: string[] }[] {
  const words = intent
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
  return [...new Set(words.map(stem))]
    .filter((w) => w.length > 1)
    .map((word) => ({ word, forms: [word, ...(SYNONYMS[word] ?? []).map(stem)] }));
}

function keysOf(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 5 || out.length > 200) return out;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 3)) keysOf(item, out, depth + 1);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      out.push(key);
      keysOf(item, out, depth + 1);
    }
  }
  return out;
}

const tokens = (text: string) =>
  new Set(
    text
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .map(stem)
      .filter(Boolean),
  );

export interface Relevance {
  score: number;
  /** The intent words it matched. */
  matched: string[];
}

/** How well a titled, described thing with example output fits the intent. */
export function relevance(
  terms: ReturnType<typeof intentTerms>,
  item: { title: string; description?: string; example?: unknown; extra?: string },
): Relevance {
  if (terms.length === 0) return { score: 0, matched: [] };
  const strong = tokens(`${item.title} ${keysOf(item.example).join(" ")} ${item.extra ?? ""}`);
  const weak = tokens(
    `${item.description ?? ""} ${JSON.stringify(item.example ?? "").slice(0, 4000)}`,
  );
  let score = 0;
  const matched: string[] = [];
  for (const term of terms) {
    const exact = strong.has(term.word) ? 3 : weak.has(term.word) ? 1 : 0;
    const synonym = term.forms.slice(1).some((f) => strong.has(f))
      ? 2
      : term.forms.slice(1).some((f) => weak.has(f))
        ? 0.5
        : 0;
    const best = Math.max(exact, synonym);
    if (best > 0) {
      score += best;
      matched.push(term.word);
    }
  }
  // Lists usually answer "the posts", "the products": a small bonus for array output.
  if (score > 0 && Array.isArray(item.example)) score += 0.5;
  return { score, matched };
}
