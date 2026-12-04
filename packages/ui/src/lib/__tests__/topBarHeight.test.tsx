import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TopBar } from "../../components/TopBar";

type Callback = () => void;

describe("TopBar height", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty("--topbar-height");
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
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(132);

    const { unmount } = render(
      <TopBar
        chartsVisible
        theme="dark"
        colorTheme="bahonavi"
        valueMode="count"
        isAdmin={false}
        editMode={false}
        refreshing={false}
        unlockPopoverOpen={false}
        onRefreshData={vi.fn()}
        onToggleCharts={vi.fn()}
        onChangeValueMode={vi.fn()}
        onChangeTheme={vi.fn()}
        onChangeColorTheme={vi.fn()}
        onOpenAdmin={vi.fn()}
        onNewIssue={vi.fn()}
        issues={[]}
        onShowIssue={vi.fn()}
        onToggleEditMode={vi.fn()}
        onCloseUnlockPopover={vi.fn()}
        onLogin={vi.fn()}
        onUnlocked={vi.fn()}
      />,
    );
    callbacks.forEach((callback) => callback());
    expect(document.documentElement.style.getPropertyValue("--topbar-height")).toBe("132px");

    unmount();
    expect(document.documentElement.style.getPropertyValue("--topbar-height")).toBe("");
  });
});
