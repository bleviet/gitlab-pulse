import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import {
  fetchGroupEpics,
  fetchProjectLabels,
  fetchProjectMembers,
  fetchProjectMergeRequests,
  fetchProjectMilestones,
} from "../lib/api";
import { getGitLabToken } from "../lib/gitlabToken";
import {
  applyReference,
  filterQuickActions,
  findReferenceTrigger,
  formatReference,
  type ReferenceTrigger,
} from "../lib/references";
import type {
  EpicSuggestion,
  IssueItem,
  IssueLabel,
  IssueMember,
  IssueMilestone,
  MergeRequestSuggestion,
} from "../lib/types";

const MAX_SUGGESTIONS = 8;
const MEMBER_SEARCH_DELAY_MS = 200;
/**
 * Projects whose group GitLab has no epics for (Free tier or a user namespace): not asked again until
 * the page reloads. Keyed by project and by whether a personal token is connected, because the answer
 * can change with the user; connecting a token asks again.
 */
const projectsWithoutEpics = new Set<string>();

function epicsKey(projectId: number): string {
  return `${projectId}:${getGitLabToken() ? "user" : "default"}`;
}
/** The list's max-height in `global.css` plus its gap to the field. */
const LIST_HEIGHT = 250;

interface Suggestion {
  key: string;
  /** What `formatReference` turns into the inserted text. */
  value: string;
  primary: string;
  secondary?: string;
  /** GitLab's own label colour. */
  color?: string;
}

interface ReferenceTextareaProps {
  className?: string;
  rows?: number;
  "aria-label"?: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  projectId: number;
  issues: IssueItem[];
  /** Called on Ctrl/Cmd+Enter. */
  onSubmitShortcut?: () => void;
}

/** GitLab puts "Draft: " in the title of a draft merge request; the marker is shown even when an old GitLab does not. */
function withDraftMarker(mr: MergeRequestSuggestion): string {
  return mr.draft && !/^\s*[[(]?draft\b/i.test(mr.title) ? `Draft: ${mr.title}` : mr.title;
}

function includesText(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

/**
 * A textarea that suggests GitLab references while typing: `@` users, `%` milestones, `~` labels, `#`
 * issues of the same project, `!` merge requests, `&` epics (where GitLab has them) and `/` quick actions
 * at the start of a line. Enter or Tab inserts the
 * highlighted suggestion, Escape closes the list.
 */
export function ReferenceTextarea({
  className,
  rows,
  "aria-label": ariaLabel,
  placeholder,
  value,
  onChange,
  projectId,
  issues,
  onSubmitShortcut,
}: ReferenceTextareaProps) {
  const listId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const [trigger, setTrigger] = useState<ReferenceTrigger | null>(null);
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [members, setMembers] = useState<{ query: string; list: IssueMember[] } | null>(null);
  const [above, setAbove] = useState(false);
  const [mergeRequests, setMergeRequests] = useState<{ query: string; list: MergeRequestSuggestion[] } | null>(null);
  const [epics, setEpics] = useState<{ query: string; list: EpicSuggestion[] } | null>(null);
  const [milestones, setMilestones] = useState<IssueMilestone[] | null>(null);
  const [labels, setLabels] = useState<IssueLabel[] | null>(null);
  const milestonesRequested = useRef(false);
  const labelsRequested = useRef(false);

  const char = trigger?.char ?? null;
  const query = trigger?.query ?? "";

  // Members are searched on the server; a response for an older query must not replace a newer one, and
  // results only show for the query they were fetched for.
  useEffect(() => {
    if (char !== "@") {
      setMembers(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      fetchProjectMembers(projectId, query)
        .then((list) => {
          if (current) setMembers({ query, list });
        })
        .catch(() => {
          if (current) setMembers(null);
        });
    }, MEMBER_SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [char, query, projectId]);

  useEffect(() => {
    if (char !== "!") {
      setMergeRequests(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      fetchProjectMergeRequests(projectId, query)
        .then((list) => {
          if (current) setMergeRequests({ query, list });
        })
        .catch(() => {
          if (current) setMergeRequests(null);
        });
    }, MEMBER_SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [char, query, projectId]);

  useEffect(() => {
    if (char !== "&" || projectsWithoutEpics.has(epicsKey(projectId))) {
      setEpics(null);
      return;
    }
    const key = epicsKey(projectId);
    let current = true;
    const timer = setTimeout(() => {
      fetchGroupEpics(projectId, query)
        .then((result) => {
          if (!result.available) projectsWithoutEpics.add(key);
          if (current) setEpics(result.available ? { query, list: result.epics } : null);
        })
        .catch(() => {
          if (current) setEpics(null);
        });
    }, MEMBER_SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [char, query, projectId]);

  useEffect(() => {
    if (char !== "%" || milestones !== null || milestonesRequested.current) return;
    milestonesRequested.current = true;
    fetchProjectMilestones(projectId)
      .then(setMilestones)
      .catch(() => {
        milestonesRequested.current = false;
      });
  }, [char, milestones, projectId]);

  useEffect(() => {
    if (char !== "~" || labels !== null || labelsRequested.current) return;
    labelsRequested.current = true;
    fetchProjectLabels(projectId)
      .then(setLabels)
      .catch(() => {
        labelsRequested.current = false;
      });
  }, [char, labels, projectId]);

  const suggestions = useMemo<Suggestion[]>(() => {
    switch (char) {
      case "@":
        return (members?.query === query ? members.list : []).map((m) => ({
          key: `u${m.id}`,
          value: m.username,
          primary: m.name,
          secondary: `@${m.username}`,
        }));
      case "%":
        return [...(milestones ?? [])]
          .filter((m) => includesText(m.title, query))
          .sort((a, b) => Number(b.state === "active") - Number(a.state === "active"))
          .map((m) => ({
            key: `m${m.id}`,
            value: m.title,
            primary: m.title,
            ...(m.state === "closed" ? { secondary: "closed" } : {}),
          }));
      case "~":
        return (labels ?? [])
          .filter((l) => includesText(l.name, query))
          .map((l) => ({ key: `l${l.name}`, value: l.name, primary: l.name, color: l.color }));
      case "#":
        return issues
          .filter(
            (i) =>
              i.project_id === projectId &&
              (String(i.iid).startsWith(query) || includesText(i.title, query)),
          )
          .map((i) => ({
            key: `i${i.id}`,
            value: String(i.iid),
            primary: `#${i.iid}`,
            secondary: i.title,
          }));
      case "!":
        return (mergeRequests?.query === query ? mergeRequests.list : []).map((mr) => ({
          key: `r${mr.iid}`,
          value: String(mr.iid),
          primary: `!${mr.iid}`,
          secondary: withDraftMarker(mr),
        }));
      case "&":
        return (epics?.query === query ? epics.list : []).map((e) => ({
          key: `e${e.iid}`,
          value: String(e.iid),
          primary: `&${e.iid}`,
          secondary: e.title,
        }));
      case "/":
        return filterQuickActions(query).map((a) => ({
          key: `a${a.name}`,
          value: a.name,
          primary: `/${a.name}`,
          secondary: a.description,
        }));
      default:
        return [];
    }
  }, [char, query, members, mergeRequests, epics, milestones, labels, issues, projectId]);

  const shown = suggestions.slice(0, MAX_SUGGESTIONS);
  const open = trigger !== null && trigger.start !== dismissedStart && shown.length > 0;
  const activeIndex = Math.min(active, Math.max(shown.length - 1, 0));
  const optionId = (index: number) => `${listId}-option-${index}`;

  // The comment box sits at the bottom of the drawer; open the list above the field when it would leave the viewport.
  useLayoutEffect(() => {
    if (!open || !textareaRef.current) return;
    const rect = textareaRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    setAbove(spaceBelow < LIST_HEIGHT && rect.top > spaceBelow);
  }, [open]);

  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    if (caret === null) return;
    pendingCaret.current = null;
    textareaRef.current?.setSelectionRange(caret, caret);
  }, [value]);

  const track = (el: HTMLTextAreaElement) => {
    const next = findReferenceTrigger(el.value, el.selectionStart);
    setTrigger(next);
    if (next === null) setDismissedStart(null);
    setActive(0);
  };

  const insert = (suggestion: Suggestion) => {
    if (!trigger) return;
    const result = applyReference(
      value,
      trigger,
      formatReference(trigger.char, suggestion.value),
    );
    pendingCaret.current = result.caret;
    setTrigger(null);
    onChange(result.text);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onSubmitShortcut?.();
      return;
    }
    if (!open || !trigger) return;
    const selected = shown[activeIndex];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : shown.length - 1;
      setActive((activeIndex + step) % shown.length);
    } else if ((e.key === "Enter" || e.key === "Tab") && selected) {
      e.preventDefault();
      insert(selected);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setDismissedStart(trigger.start);
    }
  };

  return (
    <div className="reference-suggest-wrap">
      <textarea
        ref={textareaRef}
        className={className}
        rows={rows}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-expanded={open}
        aria-activedescendant={open ? optionId(activeIndex) : undefined}
        onChange={(e) => {
          onChange(e.target.value);
          track(e.target);
        }}
        onSelect={(e) => track(e.currentTarget)}
        onKeyDown={handleKeyDown}
        onBlur={() => setTrigger(null)}
      />
      {open && (
        <ul
          className={above ? "reference-suggest reference-suggest--above" : "reference-suggest"}
          id={listId}
          role="listbox"
          onMouseDown={(e) => e.preventDefault()}
        >
          {shown.map((suggestion, index) => (
            <li
              key={suggestion.key}
              id={optionId(index)}
              role="option"
              aria-selected={index === activeIndex}
              className="reference-suggest-option"
              onMouseDown={(e) => {
                e.preventDefault();
                insert(suggestion);
              }}
            >
              {suggestion.color && (
                <span
                  className="reference-suggest-swatch"
                  style={{ "--label-color": suggestion.color } as CSSProperties}
                  aria-hidden="true"
                />
              )}
              <span className="reference-suggest-primary">{suggestion.primary}</span>
              {suggestion.secondary && (
                <span className="reference-suggest-secondary">{suggestion.secondary}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
