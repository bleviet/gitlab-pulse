import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TopBar } from "../../components/TopBar";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  IS_DEMO: true,
}));

describe("My work in demo mode", () => {
  it("is not offered", () => {
    render(
      <TopBar
        chartsVisible={false}
        theme="dark"
        colorTheme="bahonavi"
        valueMode="count"
        isAdmin={false}
        editMode={false}
        unlockPopoverOpen={false}
        refreshing={false}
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
    expect(screen.queryByRole("button", { name: "My work" })).toBeNull();
    expect(screen.queryByRole("button", { name: /New issue/ })).toBeNull();
  });
});
