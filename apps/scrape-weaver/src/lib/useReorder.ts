import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useRef } from "react";
import { flushSync } from "react-dom";

const SETTLE_MS = 180;
/** How close to the edge of the scrolling area starts scrolling, and how fast. */
const EDGE = 48;
const MAX_SPEED = 14;

function scrollerOf(list: HTMLElement): HTMLElement {
  for (let e = list.parentElement; e; e = e.parentElement) {
    if (e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)) {
      return e;
    }
  }
  return document.scrollingElement as HTMLElement;
}

/**
 * Drag to reorder a list by a handle in each item. While dragging, the item
 * follows the pointer and the others make room; styles are written straight
 * to the elements, so nothing renders until the item is dropped.
 */
export function useReorder(
  list: RefObject<HTMLElement | null>,
  onMove: (from: number, to: number) => void,
) {
  const move = useRef(onMove);
  move.current = onMove;
  /** Ends the current drag at once. */
  const finish = useRef<(() => void) | null>(null);
  useEffect(() => () => finish.current?.(), []);

  const start = (from: number, e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !list.current) return;
    finish.current?.();
    const handle = e.currentTarget;
    const parent = list.current;
    const items = [...parent.children] as HTMLElement[];
    const item = items[from];
    if (!item || items.length < 2) return;
    e.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(e.pointerId);

    const scroller = scrollerOf(parent);
    const boxes = items.map((other) => ({ top: other.offsetTop, height: other.offsetHeight }));
    const own = boxes[from]!;
    const lowest = boxes[0]!.top - own.top;
    const last = boxes.at(-1)!;
    const highest = last.top + last.height - own.height - own.top;
    const startY = e.clientY;
    const startScroll = scroller.scrollTop;
    let pointerY = startY;
    let to = from;
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    parent.classList.add("reordering");
    item.classList.add("dragged");

    const place = () => {
      const wanted = pointerY - startY + scroller.scrollTop - startScroll;
      const inside = Math.min(highest, Math.max(lowest, wanted));
      item.style.transform = `translateY(${inside + (wanted - inside) * 0.15}px)`;
      const center = own.top + inside + own.height / 2;
      to = from;
      for (const [i, box] of boxes.entries()) {
        if (i === from) continue;
        // Past the middle of the space the other item would leave.
        const middle = box.top + box.height / 2;
        if (i > from && center + own.height / 2 > middle) to = Math.max(to, i);
        if (i < from && center - own.height / 2 < middle) to = Math.min(to, i);
      }
      for (const [i, other] of items.entries()) {
        if (i === from) continue;
        const shift = i > from && i <= to ? -own.height : i < from && i >= to ? own.height : 0;
        other.style.transform = shift === 0 ? "" : `translateY(${shift}px)`;
      }
    };
    const scroll = () => {
      const page = scroller === document.scrollingElement;
      const box = page ? { top: 0, bottom: innerHeight } : scroller.getBoundingClientRect();
      const over =
        Math.min(0, pointerY - box.top - EDGE) || Math.max(0, pointerY - box.bottom + EDGE);
      if (over !== 0) {
        const before = scroller.scrollTop;
        scroller.scrollTop += Math.max(-1, Math.min(1, over / EDGE)) * MAX_SPEED;
        if (scroller.scrollTop !== before) place();
      }
      frame = requestAnimationFrame(scroll);
    };
    frame = requestAnimationFrame(scroll);

    const release = () => {
      cancelAnimationFrame(frame);
      handle.removeEventListener("pointermove", onPointerMove);
      handle.removeEventListener("pointerup", drop);
      handle.removeEventListener("pointercancel", cancel);
      handle.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("keydown", onKeyDown, true);
    };
    const settle = () => {
      release();
      const between = boxes.slice(Math.min(from, to), Math.max(from, to) + 1);
      const shift = between.reduce((sum, box) => sum + box.height, 0) - own.height;
      item.classList.add("settling");
      item.style.transform = `translateY(${to > from ? shift : -shift}px)`;
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      timer = setTimeout(done, still ? 0 : SETTLE_MS);
    };
    const done = () => {
      release();
      clearTimeout(timer);
      finish.current = null;
      // The new order and the end of the transforms show in the same frame.
      if (to !== from && parent.isConnected) flushSync(() => move.current(from, to));
      parent.classList.remove("reordering");
      item.classList.remove("dragged", "settling");
      for (const other of items) other.style.transform = "";
    };
    const drop = () => settle();
    const cancel = () => {
      to = from;
      for (const other of items) if (other !== item) other.style.transform = "";
      settle();
    };
    const onPointerMove = (event: globalThis.PointerEvent) => {
      pointerY = event.clientY;
      place();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    handle.addEventListener("pointermove", onPointerMove);
    handle.addEventListener("pointerup", drop);
    handle.addEventListener("pointercancel", cancel);
    handle.addEventListener("lostpointercapture", cancel);
    window.addEventListener("keydown", onKeyDown, true);
    finish.current = done;
  };

  /** Props for the handle of an item. The arrow keys move it too. */
  return (index: number, count: number) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => start(index, e),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      const to = e.key === "ArrowUp" ? index - 1 : e.key === "ArrowDown" ? index + 1 : -1;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      e.stopPropagation();
      if (to >= 0 && to < count) onMove(index, to);
    },
  });
}
