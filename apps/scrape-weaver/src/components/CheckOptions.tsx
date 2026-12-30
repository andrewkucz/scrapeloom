import { useState } from "react";
import { Dialog } from "./common.tsx";

export type CheckMode = "shape" | "subset" | "exact";

const MODES: Record<CheckMode, { label: string; summary: string; detail: string }> = {
  shape: {
    label: "Shape",
    summary: "Same fields and types as the example. Values can change.",
    detail:
      "Fails when a field goes missing, changes type or wasn't in the example, or when a list comes back empty. The best choice for most live pages, where prices, dates and headlines change.",
  },
  subset: {
    label: "Subset",
    summary: "Every value in the example must come back the same. Extra data is fine.",
    detail:
      "New fields and longer lists pass, but lists are compared in order, from the first item. Good when the example holds only facts that don't change, such as a product's name and SKU.",
  },
  exact: {
    label: "Exact",
    summary: "The output must be identical to the example.",
    detail:
      "Any changed value, extra field or added list item fails. Only for pages that never change.",
  },
};

/** The comparison mode of a health check, its minimum coverage, and what they mean. */
export function CheckOptions({
  mode,
  onModeChange,
  minCoverage,
  onMinCoverageChange,
  onMinCoverageBlur,
}: {
  mode: CheckMode;
  onModeChange: (mode: CheckMode) => void;
  /** As typed: a ratio from 0 to 1, or empty for none. */
  minCoverage: string;
  onMinCoverageChange: (value: string) => void;
  onMinCoverageBlur?: () => void;
}) {
  return (
    <>
      <label className="field inline">
        <span>Compare</span>
        <select value={mode} onChange={(e) => onModeChange(e.target.value as CheckMode)}>
          {(Object.keys(MODES) as CheckMode[]).map((value) => (
            <option key={value} value={value}>
              {MODES[value].label}
            </option>
          ))}
        </select>
      </label>
      <label className="field inline">
        <span>Min coverage</span>
        <input
          className="min-coverage"
          type="number"
          min={0}
          max={1}
          step={0.05}
          placeholder="none"
          value={minCoverage}
          onChange={(e) => onMinCoverageChange(e.target.value)}
          onBlur={onMinCoverageBlur}
        />
      </label>
    </>
  );
}

/** What the chosen options do, in a sentence or two, with the full explanation behind a button. */
export function CheckExplanation({ mode, minCoverage }: { mode: CheckMode; minCoverage: string }) {
  const [open, setOpen] = useState(false);
  const percent = Math.round(Number(minCoverage) * 100);
  return (
    <div className="check-explanation muted small-text">
      <span>
        <strong>{MODES[mode].label}:</strong> {MODES[mode].summary}
        {minCoverage !== "" && ` Degraded if any field is found less than ${percent}% of the time.`}
      </span>{" "}
      <button type="button" className="link-button" onClick={() => setOpen(true)}>
        How checks work
      </button>
      {open && <CheckGuide onClose={() => setOpen(false)} />}
    </div>
  );
}

function CheckGuide({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="How health checks work" size="form" onClose={onClose}>
      <div className="check-guide">
        <p>
          A check runs the scraper on the live site with its example inputs, then compares the
          output with the example output saved in the definition.
        </p>
        <section>
          <h3>Compare</h3>
          <p>How closely the output has to match. If it doesn't, the check is broken.</p>
          <dl>
            {Object.entries(MODES).map(([value, { label, summary, detail }]) => (
              <div key={value}>
                <dt>{label}</dt>
                <dd>
                  <strong>{summary}</strong> {detail}
                </dd>
              </div>
            ))}
          </dl>
        </section>
        <section>
          <h3>Min coverage</h3>
          <p>
            A field's coverage is how often it was found. If 18 of 20 products had a price, the
            price field's coverage is 0.9, or 90%.
          </p>
          <p>
            Set a minimum from 0 to 1, and the check is degraded when any single field falls below
            it, even if the overall coverage is higher. This catches fields that are starting to go
            missing while the output still matches. Leave it empty to show coverage without
            affecting the result.
          </p>
        </section>
      </div>
    </Dialog>
  );
}
