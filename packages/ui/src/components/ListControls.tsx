import type { ListId } from "../lib/types";

const LISTS: readonly { id: ListId; label: string }[] = [
  { id: "issues", label: "Issues" },
  { id: "merge-requests", label: "Merge requests" },
];

const TODOS = { id: "todos", label: "To-dos" } as const;

interface ListControlsProps {
  list: ListId;
  onChangeList: (list: ListId) => void;
}

/**
 * First in the toolbar of every list: the switch between the issues and the merge requests. The to-dos are
 * reached from the account menu or with `g d`; their segment is there only while that list is shown.
 */
export function ListControls({ list, onChangeList }: ListControlsProps) {
  const items = list === "todos" ? [...LISTS, TODOS] : LISTS;
  return (
    <div className="insights-segmented" role="group" aria-label="List">
      {items.map((item) => (
        <button key={item.id} type="button" aria-pressed={list === item.id} onClick={() => onChangeList(item.id)}>
          {item.label}
        </button>
      ))}
    </div>
  );
}
