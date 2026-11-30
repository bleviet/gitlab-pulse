import type { RuleSaveResponse } from "../../lib/types";
import { RulePopover } from "./RulePopover";
import { TextView } from "./TextView";

interface BrokenFileEditorProps {
  name: string;
  canEdit: boolean;
  onSaved: (res: RuleSaveResponse) => Promise<void>;
  onSessionExpired: () => void;
  onClose: () => void;
}

/** The YAML editor for a rule file the server could not read, so it can be fixed. */
export function BrokenFileEditor({
  name,
  canEdit,
  onSaved,
  onSessionExpired,
  onClose,
}: BrokenFileEditorProps) {
  return (
    <RulePopover
      id="broken-file"
      title={`Fix ${name}.yaml`}
      subtitle="This file could not be read, so it is ignored until it is valid."
      anchor={null}
      wide
      onClose={onClose}
    >
      <TextView
        name={name}
        canEdit={canEdit}
        dirty={false}
        onSaved={onSaved}
        onSessionExpired={onSessionExpired}
        onReloadLatest={onClose}
      />
    </RulePopover>
  );
}
