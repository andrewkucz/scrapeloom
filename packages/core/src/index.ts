/**
 * @scrapeloom/core — the declarative scraping engine of the ScrapeLoom project.
 *
 * @packageDocumentation
 */

// Primary API
export { defineScraper, run, runWithReport } from "./run.ts";
export type { UnvalidatedRunOptions, ValidatedRunOptions } from "./run.ts";
export { validateDefinition } from "./definition/compile.ts";
export {
  DEFINITION_FORMAT_VERSION,
  DEFINITION_SCHEMA_URL,
  definitionFormatVersion,
} from "./definition/format.ts";
export { inputsFromUrl, matchDefinitionUrl } from "./inputs/url.ts";
export type { UrlMatch, UrlMatchKind } from "./inputs/url.ts";
export { checkScraper, checkScrapers } from "./check/index.ts";
export type {
  CheckCoverage,
  CheckScraperOptions,
  CheckScrapersOptions,
  ScraperCheckResult,
  ScraperCheckStatus,
  SerializedScraperError,
} from "./check/index.ts";
export type { CompareMode, CompareOptions, Difference } from "./check/compare.ts";
export { inspect } from "./inspect/index.ts";
export type {
  EmbeddedSummary,
  FrameworkDetection,
  InspectContent,
  InspectFormat,
  InspectOptions,
  InspectReport,
  InspectSuggestion,
  JsonArrayCandidate,
  LinkedEndpoint,
  LinkedEndpointKind,
  ListCandidate,
  LiveViewDetection,
  LivewireDetection,
  PaginationCandidate,
  RouteDataEndpoint,
  TableCandidate,
  TurboDetection,
} from "./inspect/index.ts";

// Errors
export {
  isScraperError,
  ScraperDefinitionError,
  ScraperError,
  ScraperExtractionError,
  ScraperFetchError,
  ScraperInputError,
  ScraperOutputValidationError,
  ScraperSourceError,
  ScraperTemplateError,
} from "./errors/index.ts";
export type {
  DefinitionIssue,
  InputIssue,
  OutputIssue,
  OutputValidationOrigin,
  ScraperErrorCode,
  ScraperErrorOptions,
} from "./errors/index.ts";

// Standalone utilities (pure, no network)
export { expandUriTemplate, parseUriTemplate } from "./templates/uri-template.ts";
export type { UriTemplate } from "./templates/uri-template.ts";
export { detectBotProtection } from "./http/bot-protection.ts";
export { parseLinkHeader } from "./http/link-header.ts";
export type { WebLink } from "./http/link-header.ts";
export type { BotProtectionDetection, BotProtectionProvider } from "./http/bot-protection.ts";
export { discoverEmbeddedData, extractPageMetadata, parseFlight } from "./utilities.ts";
export type { EmbeddedCandidate } from "./embedded/discover.ts";
export type { LivewireComponent } from "./embedded/livewire.ts";
export type { PageLink, PageMetadata } from "./metadata/metadata.ts";
export type { MicrodataItem } from "./metadata/microdata.ts";
export type { MicroformatItem, MicroformatsResult } from "./metadata/microformats.ts";
export type { OpenGraphObjects } from "./metadata/open-graph.ts";
export type { RdfaItem } from "./metadata/rdfa.ts";
export type { Feed, FeedEnclosure, FeedItem, FeedPerson } from "./formats/feed.ts";
export type { SitemapEntry } from "./formats/sitemap.ts";
export type { ServerSentEvent } from "./formats/sse.ts";
export type {
  ICalAttendee,
  ICalCalendar,
  ICalendar,
  ICalEvent,
  ICalItem,
  ICalJournal,
  ICalPerson,
  ICalTodo,
} from "./formats/ical.ts";
export type { FlightElement, FlightPayload } from "./rsc/flight.ts";

// Definition and option types
export type * from "./types/definition.ts";
export type { JsonObject, JsonSchema, JsonSchemaType, JsonValue } from "./types/json.ts";
export type {
  Diagnostic,
  DiagnosticLevel,
  FetchLike,
  FieldReport,
  RequestRecord,
  RunOptions,
  RunReport,
  TraceEntry,
} from "./types/options.ts";
export type { StandardSchemaV1 } from "@standard-schema/spec";
