import type { StandardSchemaV1 } from "@standard-schema/spec";
/**
 * Validates `value` with any Standard Schema v1 validator (Zod, Valibot,
 * ArkType, Effect Schema, ...), awaiting async validators, and returns the
 * validator's output (including its transformations).
 */
export declare function validateOutput<TSchema extends StandardSchemaV1>(
  schema: TSchema,
  value: unknown,
  scraper: string,
): Promise<StandardSchemaV1.InferOutput<TSchema>>;
