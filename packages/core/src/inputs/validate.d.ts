import type { JsonSchema } from "../types/json.ts";
export declare const INPUT_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";
/** Applies schema defaults (see module docs), then validates. Returns the inputs to use. */
export declare function validateInputs(
  schema: JsonSchema | boolean | undefined,
  inputs: Record<string, unknown> | undefined,
  scraper: string,
): Record<string, unknown>;
