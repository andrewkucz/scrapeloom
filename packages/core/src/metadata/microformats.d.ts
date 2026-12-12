export interface MicroformatsResult {
  items: MicroformatItem[];
  rels: Record<string, string[]>;
  "rel-urls": Record<
    string,
    {
      rels: string[];
      text?: string;
      [key: string]: unknown;
    }
  >;
}
export interface MicroformatItem {
  type: string[];
  id?: string;
  value?: unknown;
  properties: Record<string, unknown[]>;
  children?: MicroformatItem[];
}
export declare function extractMicroformats(html: string, baseUrl: string): MicroformatsResult;
