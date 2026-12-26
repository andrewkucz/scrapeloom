import type { CheckStatus } from "../../server/types.ts";
import { CHECK_INTERVALS } from "../lib/scrapers.ts";

export function intervalLabel(minutes: number | null): string {
  return CHECK_INTERVALS.find((i) => i.minutes === minutes)?.label ?? `Every ${minutes} min`;
}

/** The last checks as a strip of coloured ticks, oldest on the left. */
export function CheckStrip({ checks }: { checks: { status: CheckStatus; at: number }[] }) {
  if (checks.length === 0) return <span className="muted small-text">No checks yet</span>;
  return (
    <span className="check-strip" aria-label={`Last ${checks.length} checks`}>
      {[...checks].reverse().map((check, i) => (
        <span
          key={i}
          className={`tick status-${check.status}`}
          title={`${check.status} · ${new Date(check.at).toLocaleString()}`}
        />
      ))}
    </span>
  );
}
