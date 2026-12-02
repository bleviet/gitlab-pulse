import { useEffect, useMemo, useRef, useState } from "react";
import { Wand2 } from "lucide-react";
import type { LabelInventoryItem } from "../../lib/labelInventory";
import { matchesPattern, ruleLabelPatterns } from "../../lib/rulePatterns";
import {
  applySuggestions,
  isBacklogWord,
  otherUnmappedLabels,
  SUGGEST_SCOPES,
  suggestRows,
  type StageKind,
  type SuggestSection,
} from "../../lib/ruleSuggestions";
import { STAGE_KIND_LABELS } from "../../lib/ruleDraft";
import type { RuleSetBody } from "../../lib/types";
import { rowNamesForSection } from "./sections";

const OTHER_LIMIT = 20;

const KIND_WORDS: Record<StageKind, string> = {
  active: `${STAGE_KIND_LABELS.active.toLowerCase()} stage`,
  waiting: `${STAGE_KIND_LABELS.waiting.toLowerCase()} stage`,
  completed: `${STAGE_KIND_LABELS.completed.toLowerCase()} stage`,
};

const NOUNS: Record<SuggestSection, string> = {
  type: "issue types",
  impact: "impact levels",
  priority: "priority levels",
  stages: "stages",
};

interface SuggestFromLabelsProps {
  section: SuggestSection;
  rule: RuleSetBody;
  inventory: LabelInventoryItem[];
  canEdit: boolean;
  /** Start with the suggestions expanded and all ticked. */
  autoOpen?: boolean;
  onChange: (next: RuleSetBody) => void;
}

export function SuggestFromLabels({
  section,
  rule,
  inventory,
  canEdit,
  autoOpen = false,
  onChange,
}: SuggestFromLabelsProps) {
  const suggestions = useMemo(() => suggestRows(section, rule, inventory), [section, rule, inventory]);
  const others = useMemo(
    () =>
      otherUnmappedLabels(
        rule,
        inventory,
        suggestions.map((s) => s.label),
      ),
    [rule, inventory, suggestions],
  );
  const backlogLabels = useMemo(() => {
    if (section !== "stages") return [];
    const patterns = ruleLabelPatterns(rule);
    return inventory.filter(
      (item) =>
        item.count > 0 &&
        isBacklogWord(item.name) &&
        !patterns.some((pattern) => matchesPattern(pattern, item.name)),
    );
  }, [section, rule, inventory]);
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState(autoOpen);
  const [chosen, setChosen] = useState<Set<string>>(
    () => new Set(autoOpen ? suggestions.map((s) => s.label) : []),
  );
  const panelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (autoOpen) panelRef.current?.scrollIntoView?.({ block: "start" });
  }, [autoOpen]);
  if (!canEdit) return null;

  const scope = SUGGEST_SCOPES[section][0];
  const empty = rowNamesForSection(rule, section).length === 0;
  if (!empty && suggestions.length === 0 && !open) return null;

  const openPanel = () => {
    setChosen(new Set(suggestions.map((s) => s.label)));
    setOpen(true);
  };

  const rowNames = rowNamesForSection(rule, section);

  const addOther = (item: LabelInventoryItem, target: string) => {
    const name = target === "new" ? item.name : rowNames[Number(target.slice(4))];
    if (!name?.trim()) return;
    onChange(
      applySuggestions(section, rule, [
        {
          name,
          label: item.name,
          count: item.count,
          existingRowIndex: null,
          ...(section === "stages" ? { kind: "active" as const } : {}),
        },
      ]),
    );
  };

  const apply = () => {
    onChange(
      applySuggestions(
        section,
        rule,
        suggestions.filter((s) => chosen.has(s.label)),
      ),
    );
    setOpen(false);
  };

  return (
    <>
      {empty && (
        <p className="settings-hint settings-add-row-note">
          You have no {NOUNS[section]} yet. Start from the labels your issues already use.
        </p>
      )}
      <button
        type="button"
        className={`${empty ? "insights-btn-primary" : "insights-btn-secondary"} settings-btn-small`}
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openPanel())}
      >
        <Wand2 size={13} />
        <span>Suggest ({suggestions.length})</span>
      </button>
      {open && (
        <div ref={panelRef} className="settings-suggest" role="group" aria-label="Suggestions from your labels">
          {suggestions.length === 0 ? (
            <p className="settings-hint">
              No labels we recognise as {NOUNS[section]} were found on your issues.
            </p>
          ) : (
            <>
              <p className="settings-hint">
                We recognised these by their name, such as {scope}::… or common words. Tick the ones
                you want; nothing is saved until you choose Save &amp; apply.
              </p>
              <ul className="settings-suggest-list">
                {suggestions.map((s) => (
                  <li key={s.label}>
                    <label className="settings-check">
                      <input
                        type="checkbox"
                        checked={chosen.has(s.label)}
                        onChange={(e) => {
                          const next = new Set(chosen);
                          if (e.target.checked) next.add(s.label);
                          else next.delete(s.label);
                          setChosen(next);
                        }}
                      />
                      <span>
                        <strong>{s.name}</strong> ← {s.label} · {s.count}{" "}
                        {s.count === 1 ? "issue" : "issues"}
                        {s.kind && ` · ${KIND_WORDS[s.kind]}`}
                        {s.existingRowIndex !== null && " · added to the existing row"}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
          {backlogLabels.length > 0 && (
            <p className="settings-hint">
              Backlog is automatic: {backlogLabels.map((item) => item.name).join(", ")} need
              {backlogLabels.length === 1 ? "s" : ""} no stage.
            </p>
          )}
          {others.length > 0 && (
            <div
              className="settings-suggest-other"
              role="group"
              aria-label="Other labels on your issues not used by any rule"
            >
              <p className="settings-hint">
                <strong>Other labels on your issues not used by any rule.</strong> Pick a row to add
                one as a label matcher.
              </p>
              <ul className="settings-suggest-list">
                {(showAll ? others : others.slice(0, OTHER_LIMIT)).map((item) => (
                  <li key={item.name} className="settings-suggest-other-item">
                    <span>
                      {item.name} · {item.count} {item.count === 1 ? "issue" : "issues"}
                    </span>
                    <select
                      className="settings-select"
                      aria-label={`Add ${item.name} to`}
                      value=""
                      onChange={(e) => addOther(item, e.target.value)}
                    >
                      <option value="" disabled>
                        Add to…
                      </option>
                      <option value="new">New row</option>
                      {rowNames.map(
                        (name, index) =>
                          name.trim() && (
                            <option key={index} value={`row:${index}`}>
                              {name}
                            </option>
                          ),
                      )}
                    </select>
                  </li>
                ))}
              </ul>
              {others.length > OTHER_LIMIT && (
                <button
                  type="button"
                  className="insights-btn-secondary settings-btn-small"
                  onClick={() => setShowAll(!showAll)}
                >
                  {showAll ? "Show fewer" : `Show all ${others.length}`}
                </button>
              )}
            </div>
          )}
          <div className="settings-modal-actions">
            <button type="button" className="insights-btn-secondary" onClick={() => setOpen(false)}>
              Cancel
            </button>
            {suggestions.length > 0 && (
              <button
                type="button"
                className="insights-btn-primary"
                disabled={chosen.size === 0}
                onClick={apply}
              >
                Add selected
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
