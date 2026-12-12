export interface CsvOptions {
  delimiter?: string;
  header?: boolean;
  columns?: readonly string[];
}
/** Parses CSV text into rows of string cells. */
export declare function parseCsvRows(text: string, delimiter: string): string[][];
/** Picks the candidate delimiter occurring most often (outside quotes) in the first line. */
export declare function detectDelimiter(text: string): string;
/**
 * Parses CSV into objects keyed by the header row (or `columns`), or into
 * arrays when `header` is `false` and no `columns` are given. Duplicate or
 * empty header names get a numeric suffix (`name_2`, `column3`).
 */
export declare function parseCsv(
  text: string,
  options: CsvOptions & {
    delimiter: string;
  },
): unknown[];
