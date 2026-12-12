export interface VariableSpec {
  name: string;
  explode: boolean;
  /** Prefix length (1-9999) when a `:n` modifier is present. */
  prefix?: number;
}
export interface TemplateExpression {
  operator: string;
  variables: VariableSpec[];
}
export type TemplatePart = string | TemplateExpression;
/** A parsed, validated URI Template. */
export interface UriTemplate {
  readonly template: string;
  readonly parts: readonly TemplatePart[];
  /** Every variable name referenced by the template, in order, without duplicates. */
  readonly variables: readonly string[];
  expand(variables: Readonly<Record<string, unknown>>): string;
}
/** Parses (and caches) a URI Template, throwing {@link ScraperTemplateError} on syntax errors. */
export declare function parseUriTemplate(template: string): UriTemplate;
/** Parses and expands a URI Template in one step. */
export declare function expandUriTemplate(
  template: string,
  variables: Readonly<Record<string, unknown>>,
): string;
