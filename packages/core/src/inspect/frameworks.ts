/**
 * Detection of server-rendered UI frameworks for `inspect()`: Laravel
 * Livewire, Phoenix LiveView, and Hotwire Turbo. These frameworks render
 * complete HTML on the server and keep it up to date over the network
 * (Livewire update requests, LiveView WebSocket diffs, Turbo Streams), so
 * the report says what is on the page and how to reach the rest.
 */
import type { CheerioAPI } from "cheerio/slim";
import type { EmbeddedCandidate } from "../embedded/discover.ts";
import type { LivewireComponent } from "../embedded/livewire.ts";
import { resolveUrl } from "../extract/urls.ts";

/** A server-rendered UI framework detected in an inspected page. */
export type FrameworkDetection = LivewireDetection | LiveViewDetection | TurboDetection;

/** Laravel Livewire components (state is available as the `livewire` embedded kind). */
export interface LivewireDetection {
  framework: "livewire";
  summary: string;
  /** Livewire major version (from the component markup), or `null` when no component was decoded. */
  version: 2 | 3 | null;
  components: { name: string | null; id: string | null; parent: string | null }[];
  /** The update endpoint from Livewire's script tag (`data-update-uri`), when present. */
  updateUri: string | null;
}

/**
 * Phoenix LiveView. The page is a complete server render; later updates
 * arrive as diffs over a WebSocket, and `data-phx-session` / `data-phx-static`
 * are signed tokens, so neither is decoded.
 */
export interface LiveViewDetection {
  framework: "phoenix-liveview";
  summary: string;
  /** Every LiveView container (`data-phx-session`): the main view first, then nested ones. */
  views: { id: string | null; main: boolean; parent: string | null; sticky: boolean }[];
  /** Rendered LiveComponents (`data-phx-component`). */
  components: number;
  /** Ids of stream containers (`phx-update="stream"`); stream items are their children. */
  streams: string[];
}

/** Hotwire Turbo frames, stream actions, and live stream sources. */
export interface TurboDetection {
  framework: "turbo";
  summary: string;
  /**
   * `<turbo-frame>` elements. Frames with a `src` load their content with a
   * separate request: `follow` the `src` (sending `Turbo-Frame: <id>`).
   */
  frames: { id: string | null; src: string | null; loading: "eager" | "lazy"; selector: string }[];
  /** `<turbo-stream>` actions in the document (a Turbo Stream response, or inline streams). */
  streams: { action: string | null; target: string | null; targets: string | null }[];
  /** `<turbo-stream-source>` / `<turbo-cable-stream-source>` elements (WebSocket/SSE channels; not fetched). */
  streamSources: number;
}

export function detectFrameworks(
  $: CheerioAPI,
  candidates: readonly EmbeddedCandidate[],
  baseUrl: string,
): FrameworkDetection[] {
  const detections: FrameworkDetection[] = [];
  const livewire = detectLivewire($, candidates);
  if (livewire) detections.push(livewire);
  const liveView = detectLiveView($);
  if (liveView) detections.push(liveView);
  const turbo = detectTurbo($, baseUrl);
  if (turbo) detections.push(turbo);
  return detections;
}

function detectLivewire(
  $: CheerioAPI,
  candidates: readonly EmbeddedCandidate[],
): LivewireDetection | undefined {
  const components = candidates
    .filter((candidate) => candidate.kind === "livewire")
    .map((candidate) => candidate.value as LivewireComponent);
  const script = $("script[data-update-uri]").first();
  const hasScript =
    script.length > 0 &&
    (/livewire/i.test(script.attr("src") ?? "") || script.attr("data-csrf") !== undefined);
  if (components.length === 0 && !hasScript && $("[wire\\:id]").length === 0) return undefined;
  const version = components[0]?.version ?? null;
  const names = [...new Set(components.map((component) => component.name ?? "?"))];
  return {
    framework: "livewire",
    summary:
      components.length > 0
        ? `Livewire ${version}: ${plural(components.length, "component")} (${names.slice(0, 5).join(", ")}${names.length > 5 ? ", …" : ""}). Component state is the "livewire" embedded kind.`
        : "Livewire markers found, but no component snapshot could be decoded.",
    version,
    components: components.map(({ name, id, parent }) => ({ name, id, parent })),
    updateUri: hasScript ? (script.attr("data-update-uri") ?? null) : null,
  };
}

function detectLiveView($: CheerioAPI): LiveViewDetection | undefined {
  const containers = $("[data-phx-session]");
  if (containers.length === 0 && $("[data-phx-main]").length === 0) return undefined;
  const views = containers.toArray().map((element) => ({
    id: element.attribs.id ?? null,
    main: element.attribs["data-phx-main"] !== undefined,
    parent: element.attribs["data-phx-parent-id"] ?? null,
    sticky: element.attribs["data-phx-sticky"] !== undefined,
  }));
  views.sort((a, b) => Number(b.main) - Number(a.main));
  const components = $("[data-phx-component]").length;
  const streams = $('[phx-update="stream"][id]')
    .toArray()
    .map((element) => element.attribs.id!);
  return {
    framework: "phoenix-liveview",
    summary: `Phoenix LiveView: ${plural(views.length, "LiveView")}, ${plural(components, "LiveComponent")}, ${plural(streams.length, "stream")}. The page is a full server render: extract it with CSS. Session tokens are signed and updates arrive over a WebSocket, so neither is decoded.`,
    views,
    components,
    streams,
  };
}

function detectTurbo($: CheerioAPI, baseUrl: string): TurboDetection | undefined {
  const frames = $("turbo-frame")
    .toArray()
    .map((element) => {
      const id = element.attribs.id ?? null;
      const src = element.attribs.src;
      return {
        id,
        src: src ? (resolveUrl(src, baseUrl) ?? src) : null,
        loading: element.attribs.loading === "lazy" ? ("lazy" as const) : ("eager" as const),
        selector: id
          ? /^[A-Za-z][\w-]*$/.test(id)
            ? `turbo-frame#${id}`
            : `turbo-frame[id=${JSON.stringify(id)}]`
          : "turbo-frame",
      };
    });
  const streams = $("turbo-stream")
    .toArray()
    .map((element) => ({
      action: element.attribs.action ?? null,
      target: element.attribs.target ?? null,
      targets: element.attribs.targets ?? null,
    }));
  const streamSources = $("turbo-stream-source, turbo-cable-stream-source").length;
  const meta = $(
    'meta[name^="turbo-"], [data-turbo-track], script[src*="turbo"], [data-turbo-frame]',
  ).length;
  if (frames.length === 0 && streams.length === 0 && streamSources === 0 && meta === 0)
    return undefined;
  const parts = [
    `${plural(frames.length, "frame")}${frames.some((frame) => frame.src) ? ` (${frames.filter((frame) => frame.src).length} loaded from a src: follow it with a "Turbo-Frame" header)` : ""}`,
    plural(streams.length, "stream action"),
  ];
  if (streamSources > 0) parts.push(`${plural(streamSources, "live stream source")} (not fetched)`);
  return {
    framework: "turbo",
    summary: `Hotwire Turbo: ${parts.join(", ")}.`,
    frames,
    streams,
    streamSources,
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
