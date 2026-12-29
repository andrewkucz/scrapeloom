import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef } from "react";
import { AI_STATUS_KEY, useAi } from "../lib/ai.ts";
import { plural } from "./common.tsx";

/** The mark on everything a model does or wrote. */
export function AiIcon() {
  return (
    <svg className="ai-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        fill="currentColor"
        d="M6.5 2.5 8 6.9l4.4 1.6L8 10.1l-1.5 4.4L5 10.1.6 8.5 5 6.9ZM12.6.8l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7Z"
      />
    </svg>
  );
}

/**
 * A button that asks a model for something (or leads to where you can). Renders nothing when AI
 * isn't set up on the server, and is disabled once today's generations are used.
 */
export function AiButton({
  children,
  busy = null,
  primary = false,
  small = false,
  disabled = false,
  title,
  onClick,
}: {
  children: ReactNode;
  /** The label while the model works. */
  busy?: string | null;
  primary?: boolean;
  small?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}) {
  const ai = useAi();
  const client = useQueryClient();
  const wasBusy = useRef(false);
  // A finished call, whether it worked or not, changes how many are left.
  useEffect(() => {
    if (wasBusy.current && busy === null) {
      void client.invalidateQueries({ queryKey: AI_STATUS_KEY });
    }
    wasBusy.current = busy !== null;
  }, [busy, client]);

  if (!ai.enabled) return null;
  const spent = ai.left === 0;
  return (
    <button
      type="button"
      className={`ai-button${primary ? " primary" : ""}${small ? " small" : ""}`}
      disabled={disabled || spent || busy !== null}
      title={spent ? "You have used today's AI generations" : title}
      onClick={onClick}
    >
      <AiIcon />
      {busy ?? children}
    </button>
  );
}

/** How many generations are left today, and the model that does them. */
export function AiUsage() {
  const ai = useAi();
  if (!ai.enabled || ai.left === null) return null;
  return (
    <span className="ai-usage muted small-text" title={ai.model ? `Model: ${ai.model}` : undefined}>
      {plural(ai.left, "generation")} left today
    </span>
  );
}

/** Offers AI where it is the easiest next step. Renders nothing when AI isn't set up. */
export function AiCallout({
  title,
  children,
  action,
  usage = true,
}: {
  title: ReactNode;
  children: ReactNode;
  action: ReactNode;
  /** Off where the view already shows how many generations are left. */
  usage?: boolean;
}) {
  const ai = useAi();
  if (!ai.enabled) return null;
  return (
    <div className="ai-callout">
      <span className="ai-badge">
        <AiIcon />
      </span>
      <div className="ai-callout-text">
        <strong>{title}</strong>
        <p className="muted small-text">{children}</p>
      </div>
      <div className="ai-callout-action">
        {action}
        {usage && <AiUsage />}
      </div>
    </div>
  );
}
