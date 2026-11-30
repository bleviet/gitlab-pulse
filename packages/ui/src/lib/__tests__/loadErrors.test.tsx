import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EditModeBar } from "../../components/settings/EditModeBar";
import type { LoadErrorItem } from "../ruleLoadErrors";

function renderBar(loadErrors: LoadErrorItem[], onOpenBrokenFile = vi.fn()) {
  render(
    <EditModeBar
      loadState="ready"
      loadError={null}
      chartsVisible
      ruleSets={[]}
      selected={null}
      defaultName={null}
      dirty={false}
      saving={false}
      problemCount={0}
      problemCountBySection={{}}
      unplacedProblems={[]}
      loadErrors={loadErrors}
      notice={null}
      activePopover={null}
      onRetryLoad={vi.fn()}
      onSelectRuleSet={vi.fn()}
      onOpenPopover={vi.fn()}
      onOpenBrokenFile={onOpenBrokenFile}
      onNewRuleSet={vi.fn()}
      onExportYaml={vi.fn()}
      onImportYaml={vi.fn()}
      onDiscard={vi.fn()}
      onSave={vi.fn()}
      onDismissNotice={vi.fn()}
      onReloadLatest={vi.fn()}
      onLock={vi.fn()}
    />,
  );
  return onOpenBrokenFile;
}

describe("EditModeBar rule file problems", () => {
  it("shows the reason per file and opens a file that cannot be read in the YAML editor", () => {
    const open = renderBar([
      { file: "broken.yaml", name: "broken", readable: false, text: "broken.yaml could not be read and is ignored: bad indent" },
      { file: "b.yaml", name: "b", readable: true, text: "Project 5 is claimed by both 'a.yaml' and 'b.yaml'. 'b.yaml' has no effect until the conflict is resolved." },
    ]);

    expect(screen.getByText(/broken\.yaml could not be read and is ignored: bad indent/)).toBeTruthy();
    expect(screen.getByText(/'b\.yaml' has no effect until the conflict is resolved/)).toBeTruthy();

    const buttons = screen.getAllByRole("button", { name: /Open broken\.yaml in the YAML editor/ });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0] as HTMLElement);
    expect(open).toHaveBeenCalledWith("broken");
  });

  it("shows nothing without problems", () => {
    renderBar([]);
    expect(screen.queryByText(/ignored/)).toBeNull();
  });
});
