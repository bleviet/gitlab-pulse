import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProcessingErrorBanner } from "../../components/ProcessingErrorBanner";
import { SyncPopover } from "../../components/SyncPopover";
import type { SyncStatus } from "../types";

const MESSAGE =
  "The rules of team 'Platform' could not be applied: required_labels needs a type classification, but the rule set defines none.";

describe("processing errors", () => {
  it("names the project and the cause in the banner", () => {
    render(<ProcessingErrorBanner errors={[{ project_id: 404, message: MESSAGE }]} />);
    expect(screen.getByRole("alert").textContent).toContain("1 project is missing from the dashboard.");
    expect(screen.getByText(`Project #404: ${MESSAGE}`)).toBeTruthy();
  });

  it("counts several projects", () => {
    render(
      <ProcessingErrorBanner
        errors={[
          { project_id: 1, message: "a" },
          { project_id: 2, message: "b" },
        ]}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("2 projects are missing from the dashboard.");
  });

  it("shows the cause on the project row of the sync popover", () => {
    const syncStatus: SyncStatus = {
      status: "1 projects",
      last_sync: "Never",
      last_sync_at: null,
      last_full_sync_at: null,
      projects: [
        { project_id: 404, last_updated_at: null, last_sync_at: null, issue_count: 3, last_error: null },
        { project_id: 5, last_updated_at: null, last_sync_at: null, issue_count: 1, last_error: null },
      ],
    };
    render(
      <SyncPopover
        syncStatus={syncStatus}
        processingErrors={[{ project_id: 404, message: MESSAGE }]}
        scheduler={null}
        nowMs={0}
        refreshing={false}
        isAdmin={false}
        onClose={() => undefined}
        onRefreshData={() => undefined}
        onOpenAdmin={() => undefined}
      />,
    );
    expect(screen.getAllByText(`Not shown: ${MESSAGE}`)).toHaveLength(1);
  });
});
