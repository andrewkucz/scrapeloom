/**
 * CSV / TSV parsing per RFC 4180: quoted fields (with `""` escapes and
 * embedded newlines), CRLF or LF line endings, an optional UTF-8 BOM, and a
 * configurable delimiter. Blank lines are skipped.
 */
import { setOwn } from "./safe.ts";

export interface CsvOptions {
  delimiter?: string;
  header?: boolean;
  columns?: readonly string[];
}

const CANDIDATE_DELIMITERS = [",", ";", "\t", "|"];

/** Parses CSV text into rows of string cells. */
export function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let fieldStarted = false;
  const input = text.replace(/^﻿/, "");

  for (let index = 0; index < input.length; index++) {
    const char = input[index]!;
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && !fieldStarted) {
      quoted = true;
      fieldStarted = true;
    } else if (input.startsWith(delimiter, index)) {
      row.push(field);
      field = "";
      fieldStarted = false;
      index += delimiter.length - 1;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[index + 1] === "\n") index++;
      row.push(field);
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      field = "";
      fieldStarted = false;
    } else {
      field += char;
      fieldStarted = true;
    }
  }
  if (quoted) throw new SyntaxError("Unterminated quoted field in CSV");
  row.push(field);
  if (row.length > 1 || row[0] !== "") rows.push(row);
  return rows;
}

/** Picks the candidate delimiter occurring most often (outside quotes) in the first line. */
export function detectDelimiter(text: string): string {
  const firstLine = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "";
  const unquoted = firstLine.replace(/"(?:[^"]|"")*"/g, "");
  let best = ",";
  let bestCount = 0;
  for (const candidate of CANDIDATE_DELIMITERS) {
    const count = unquoted.split(candidate).length - 1;
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Parses CSV into objects keyed by the header row (or `columns`), or into
 * arrays when `header` is `false` and no `columns` are given. Duplicate or
 * empty header names get a numeric suffix (`name_2`, `column3`).
 */
export function parseCsv(text: string, options: CsvOptions & { delimiter: string }): unknown[] {
  const rows = parseCsvRows(text, options.delimiter);
  const useHeader = options.header ?? options.columns === undefined;
  let names: string[] | undefined = options.columns ? [...options.columns] : undefined;
  let body = rows;
  if (useHeader && rows.length > 0) {
    names ??= rows[0]!.map((cell) => cell.trim());
    body = rows.slice(1);
  }
  if (!names) return body;
  const keys = uniqueNames(names);
  return body.map((cells) => {
    const record: Record<string, string> = {};
    const width = Math.max(keys.length, cells.length);
    for (let index = 0; index < width; index++) {
      setOwn(record, keys[index] ?? `column${index + 1}`, cells[index] ?? "");
    }
    return record;
  });
}

function uniqueNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name, index) => {
    const base = name || `column${index + 1}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}_${count}`;
  });
}
