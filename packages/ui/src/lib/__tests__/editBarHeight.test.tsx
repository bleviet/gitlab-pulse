import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditModeBar } from "../../components/settings/EditModeBar";

type Callback = () => void;

describe("EditModeBar height", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.documentElement.style.removeProperty("--editbar-height");
  });

  it("publishes its measured height for the issue drawer and clears it on unmount", () => {
    const callbacks: Callback[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: Callback) {
          callbacks.push(callback);
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(41);

    const { unmount } = render(
      <EditModeBar
        loadState="loading"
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
        loadErrors={[]}
        notice={null}
        activePopover={null}
        onRetryLoad={vi.fn()}
        onSelectRuleSet={vi.fn()}
        onOpenPopover={vi.fn()}
        onOpenBrokenFile={vi.fn()}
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
    callbacks.forEach((callback) => callback());
    expect(document.documentElement.style.getPropertyValue("--editbar-height")).toBe("41px");

    unmount();
    expect(document.documentElement.style.getPropertyValue("--editbar-height")).toBe("");
  });
});
