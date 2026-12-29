import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { describeElement, framedHtml } from "../../lib/pick/html.ts";

/** Wide enough for a site's desktop layout; narrow panes show its phone layout instead. */
const PAGE_WIDTH = 1180;
const MAX_BOXES = 400;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function boxOf(element: Element, scale: number): Box | null {
  const view = element.ownerDocument.defaultView;
  const rect = element.getBoundingClientRect();
  if (!view || (rect.width === 0 && rect.height === 0)) return null;
  return {
    x: (rect.left + view.scrollX) * scale,
    y: (rect.top + view.scrollY) * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  };
}

/**
 * The page in a frame that runs no scripts, with a layer over it that takes
 * the pointer: links do nothing, and hovering and clicking choose elements.
 * The layer is what scrolls, and the page follows it.
 */
export function PageFrame({
  html,
  url,
  onReady,
  onPick,
  scopes,
  matches,
  selected,
  focus,
}: {
  html: string;
  url: string;
  onReady: (document: Document) => void;
  onPick: (element: Element) => void;
  /** Parts that picks are limited to; empty for the whole page. */
  scopes: readonly Element[];
  /** What the current choice collects. */
  matches: readonly Element[];
  selected: Element | null;
  /** Scrolled into view when this changes. */
  focus: { element: Element } | null;
}) {
  const source = useMemo(() => framedHtml(html, url), [html, url]);
  const frame = useRef<HTMLIFrameElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [hovered, setHovered] = useState<Element | null>(null);
  const [document, setDocument] = useState<Document | null>(null);
  const pageWidth = width < 640 ? width : Math.max(width, PAGE_WIDTH);
  const scale = width === 0 ? 1 : width / pageWidth;

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(layer.current!);
    return () => observer.disconnect();
  }, []);

  // Ready once parsed: waiting for `load` would wait for every image.
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => {
    let request = 0;
    let observer: ResizeObserver | undefined;
    setHovered(null);
    const check = () => {
      const page = frame.current?.contentDocument;
      if (page?.URL !== "about:srcdoc" || page.readyState === "loading" || !page.body) {
        request = requestAnimationFrame(check);
        return;
      }
      const measure = () =>
        setHeight(Math.max(page.documentElement.scrollHeight, page.body.scrollHeight));
      observer = new ResizeObserver(measure);
      observer.observe(page.documentElement);
      observer.observe(page.body);
      measure();
      setDocument(page);
      ready.current(page);
    };
    request = requestAnimationFrame(check);
    return () => {
      cancelAnimationFrame(request);
      observer?.disconnect();
    };
  }, [source]);

  const follow = () => {
    frame.current?.contentWindow?.scrollTo(0, layer.current!.scrollTop / scale);
  };

  // Again as the page's layout settles, unless the person has moved on.
  const settled = useRef<typeof focus>(null);
  const release = () => {
    settled.current = focus;
  };
  useEffect(() => {
    if (!focus || focus === settled.current || !layer.current) return;
    const box = boxOf(focus.element, scale);
    if (!box) return;
    const view = layer.current.clientHeight;
    const { scrollTop } = layer.current;
    if (box.y >= scrollTop + 20 && box.y + Math.min(box.height, 80) <= scrollTop + view - 20)
      return;
    layer.current.scrollTop = Math.max(0, box.y - view / 3);
  }, [focus, height, scale]);

  const elementAt = (e: { clientX: number; clientY: number }): Element | null => {
    const bounds = frame.current!.getBoundingClientRect();
    const found = frame.current?.contentDocument?.elementFromPoint(
      (e.clientX - bounds.left) / scale,
      (e.clientY - bounds.top) / scale,
    );
    return found && !["html", "body"].includes(found.localName) ? found : null;
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    setHovered(elementAt(e));
  };

  const boxes = useMemo(() => {
    const all = (elements: readonly Element[]) =>
      elements.slice(0, MAX_BOXES).flatMap((element) => boxOf(element, scale) ?? []);
    return {
      scopes: all(scopes),
      matches: all(matches),
      selected: selected && boxOf(selected, scale),
    };
    // Measured again when the page grows, as images arrive.
  }, [scopes, matches, selected, scale, height]);
  const hover = hovered?.isConnected ? boxOf(hovered, scale) : null;
  const outside = hovered && scopes.length > 0 && !scopes.some((scope) => scope.contains(hovered));

  const draw = (box: Box, className: string, key?: number) => (
    <span
      key={key}
      className={`pk-box ${className}`}
      style={{
        transform: `translate(${box.x}px, ${box.y}px)`,
        width: box.width,
        height: box.height,
      }}
    />
  );

  return (
    <div className="pk-frame">
      <iframe
        ref={frame}
        title="The page"
        // Same origin so its elements can be read; without `allow-scripts` nothing in it runs.
        sandbox="allow-same-origin"
        srcDoc={source}
        tabIndex={-1}
        aria-hidden="true"
        referrerPolicy="no-referrer"
        style={{
          width: pageWidth,
          height: `${100 / scale}%`,
          transform: `scale(${scale})`,
        }}
      />
      <div
        ref={layer}
        className="pk-layer"
        onScroll={follow}
        onWheel={release}
        onPointerDown={release}
        onPointerMove={onMove}
        onPointerLeave={() => setHovered(null)}
        onClick={(e) => {
          const element = elementAt(e);
          if (element) onPick(element);
        }}
      >
        <div className="pk-canvas" style={{ height: height * scale }}>
          {document && boxes.scopes.map((box, i) => draw(box, "scope", i))}
          {document && boxes.matches.map((box, i) => draw(box, "match", i))}
          {hover && draw(hover, outside ? "hover outside" : "hover")}
          {boxes.selected && draw(boxes.selected, "selected")}
        </div>
      </div>
      {hovered && (
        <div className="pk-status" aria-hidden="true">
          <code>{describeElement(hovered)}</code>
          <span>
            {outside
              ? "Outside the repeated part"
              : (hovered.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 90)}
          </span>
        </div>
      )}
    </div>
  );
}
