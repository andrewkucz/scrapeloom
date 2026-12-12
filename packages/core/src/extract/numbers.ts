/**
 * Parses numbers from human-formatted text: currency symbols, thousands
 * separators (`,` `.` spaces, `'`), `+/-`, percent signs, and both `.` and
 * `,` decimal separators. The first number in the text is used.
 *
 * - A sign counts only when it is not attached to a word (`"SKU-123"` → 123).
 * - Space and apostrophe grouping must be real thousands groups
 *   (`"1 234 567"` → 1234567, but `"Sizes 10 12 14"` → 10).
 * - Without an explicit `decimal`, the separator is inferred: when both `.`
 *   and `,` occur, the last one is the decimal separator. A single separator
 *   followed by exactly three digits is a thousands separator (`"1,299"` →
 *   1299) unless the integer part is `0` (`"0.500"` → 0.5); otherwise it is
 *   the decimal separator (`"12,5"` → 12.5).
 */
const GROUP = "[\\s\\u00a0\\u202f'’]";
const NUMBER = new RegExp(
  `(?<![\\p{L}\\p{N}_])([-+]?)(\\d{1,3}(?:(?:${GROUP}\\d{3})+|(?:[.,]\\d{3})+)(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)*|[.,]\\d+)`,
  "u",
);

export function parseNumber(value: unknown, decimal?: "." | ","): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;

  const match = NUMBER.exec(value.replace(/[−–]/g, "-"));
  if (!match) return undefined;
  const negative = match[1] === "-";
  let text = match[2]!.replace(new RegExp(GROUP, "g"), "");
  if (text.startsWith(".") || text.startsWith(",")) text = `0${text}`;

  const separator = decimal ?? inferDecimal(text);
  const thousands = separator === "." ? "," : ".";
  text = text.split(thousands).join("");
  if (separator === ",") text = text.replace(",", ".");
  if ((text.match(/\./g) ?? []).length > 1) return undefined;

  const number = Number(text);
  if (!Number.isFinite(number)) return undefined;
  return negative ? -number : number;
}

function inferDecimal(text: string): "." | "," {
  const lastDot = text.lastIndexOf(".");
  const lastComma = text.lastIndexOf(",");
  if (lastDot !== -1 && lastComma !== -1) return lastDot > lastComma ? "." : ",";
  const separator = lastDot !== -1 ? "." : lastComma !== -1 ? "," : ".";
  const count = text.split(separator).length - 1;
  if (count === 0) return ".";
  if (count > 1) return separator === "." ? "," : ".";
  const [integer = "", fraction = ""] = text.split(separator);
  const isThousands = fraction.length === 3 && integer !== "0" && integer.length <= 3;
  return isThousands ? (separator === "." ? "," : ".") : separator;
}
