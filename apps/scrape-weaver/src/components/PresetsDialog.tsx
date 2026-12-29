import { PRESETS, type Preset } from "../lib/presets.ts";
import { Link } from "../lib/router.tsx";
import { Dialog } from "./common.tsx";

/** Working scrapers to start from, one for each kind of source. */
export function PresetsDialog({
  onPick,
  onClose,
}: {
  onPick: (preset: Preset) => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title="Start from an example"
      subtitle="Each one works as it is. Run it, then change it into what you need."
      onClose={onClose}
    >
      <div className="dialog-scroll">
        <ul className="presets">
          {PRESETS.map((preset) => (
            <li key={preset.id}>
              <button type="button" className="preset" onClick={() => onPick(preset)}>
                <span className="preset-head">
                  <strong>{preset.title}</strong>
                  <span className="code-pill">{preset.kind}</span>
                </span>
                <span>{preset.description}</span>
                <span className="muted small-text">Shows: {preset.shows.join(", ")}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="muted small-text">
          More for particular sites are in the{" "}
          <Link to="/app/explore/curated" onClick={onClose}>
            curated catalog
          </Link>
          .
        </p>
      </div>
    </Dialog>
  );
}
