import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TopBar } from "../../components/TopBar";

type Callback = () => void;

describe("TopBar wrapping", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("toggles is-wrapped when the one-row content stops fitting", () => {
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
    let barWidth = 1200;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => barWidth);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains("insights-topbar-left")) return 200;
      if (this.classList.contains("insights-topbar-right")) return 500;
      if (this.classList.contains("scope-probe")) return 400;
      return 0;
    });

    const { container } = render(
      <TopBar
        chartsVisible
        theme="dark"
        colorTheme="bahonavi"
        valueMode="count"
        isAdmin={false}
        editMode={false}
        refreshing={false}
        unlockPopoverOpen={false}
        scopeBar={<div className="scope-probe" />}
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
    const bar = container.querySelector(".insights-topbar");
    const fire = () => act(() => callbacks.forEach((callback) => callback()));

    // required = 200 + 500 + 400 = 1100
    expect(bar?.classList.contains("is-wrapped")).toBe(false);

    barWidth = 1000;
    fire();
    expect(bar?.classList.contains("is-wrapped")).toBe(true);

    barWidth = 1104;
    fire();
    expect(bar?.classList.contains("is-wrapped")).toBe(true);

    barWidth = 1108;
    fire();
    expect(bar?.classList.contains("is-wrapped")).toBe(false);
  });
});
