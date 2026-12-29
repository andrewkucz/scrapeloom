import { useCallback, useRef, useState } from "react";
import type { DefinitionFormat } from "../../server/types.ts";
import { applyEdits, type Edit } from "./textEdits.ts";

const MAX_STEPS = 100;

interface History {
  past: string[];
  future: string[];
  /** The text the history leads to. Any other text came from elsewhere. */
  text: string;
  /** Edits with the same key in a row are one step. */
  key: string | undefined;
}

/**
 * Applies edits to a text and remembers the texts before them, for undo. The
 * history starts over when the text is changed some other way.
 */
export function useTextHistory(
  text: string,
  format: DefinitionFormat,
  onChange: (text: string) => void,
) {
  const history = useRef<History>({ past: [], future: [], text, key: undefined });
  const [, render] = useState(0);
  if (history.current.text !== text) {
    history.current = { past: [], future: [], text, key: undefined };
  }

  const go = useCallback(
    (next: History) => {
      history.current = next;
      onChange(next.text);
      render((n) => n + 1);
    },
    [onChange],
  );

  const edit = useCallback(
    (edits: readonly Edit[], key?: string): boolean => {
      const current = history.current;
      const next = applyEdits(current.text, format, edits);
      if (next === undefined) return false;
      if (next === current.text) return true;
      const joined = key !== undefined && key === current.key;
      go({
        past: joined ? current.past : [...current.past, current.text].slice(-MAX_STEPS),
        future: [],
        text: next,
        key,
      });
      return true;
    },
    [format, go],
  );

  const undo = useCallback(() => {
    const { past, future, text: now } = history.current;
    const previous = past.at(-1);
    if (previous === undefined) return;
    go({ past: past.slice(0, -1), future: [now, ...future], text: previous, key: undefined });
  }, [go]);

  const redo = useCallback(() => {
    const { past, future, text: now } = history.current;
    const next = future[0];
    if (next === undefined) return;
    go({ past: [...past, now], future: future.slice(1), text: next, key: undefined });
  }, [go]);

  return {
    edit,
    undo,
    redo,
    canUndo: history.current.past.length > 0,
    canRedo: history.current.future.length > 0,
  };
}
