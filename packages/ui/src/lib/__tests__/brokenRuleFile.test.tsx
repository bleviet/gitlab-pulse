import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TextView } from "../../components/settings/TextView";
import { refreshAfterSave, warnIfIneffective } from "../../components/settings/saveFlow";
import type { RuleSaveResponse, RuleSetsResponse } from "../types";

const api = vi.hoisted(() => ({
  fetchRuleText: vi.fn(),
  saveRuleText: vi.fn(),
  fetchRules: vi.fn(),
}));

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  ...api,
}));

describe("fixing a rule file that cannot be read", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("saves against the revision the server sent with the text", async () => {
    api.fetchRuleText.mockResolvedValue({
      path: "data/rules/broken.yaml",
      text: "team: [",
      revision: "rev-from-server",
    });
    const saved = { rule_set: { name: "broken" }, job: { success: true } } as RuleSaveResponse;
    api.saveRuleText.mockResolvedValue(saved);
    const onSaved = vi.fn().mockResolvedValue(undefined);

    render(
      <TextView
        name="broken"
        canEdit
        dirty={false}
        onSaved={onSaved}
        onSessionExpired={vi.fn()}
        onReloadLatest={vi.fn()}
      />,
    );
    const editor = await screen.findByLabelText("Rule set YAML editor");
    fireEvent.change(editor, { target: { value: "team: fixed\n" } });
    fireEvent.click(screen.getByRole("button", { name: /Save YAML/ }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(api.saveRuleText).toHaveBeenCalledWith("broken", "rev-from-server", "team: fixed\n");
  });
});

describe("a saved rule file that has no effect", () => {
  it("returns the server's reason and refreshes the listing", async () => {
    const listing = {
      rule_sets: [{ name: "b", revision: "r", rule: {} }],
      load_errors: { "b.yaml": "Project 5 is claimed by both 'a.yaml' and 'b.yaml'. 'b.yaml' has no effect until the conflict is resolved." },
      default_name: null,
    } as unknown as RuleSetsResponse;
    api.fetchRules.mockResolvedValue(listing);
    const setResponse = vi.fn();

    const reason = await refreshAfterSave("b", setResponse);

    expect(reason).toContain("'b.yaml' has no effect until the conflict is resolved.");
    const update = setResponse.mock.calls[0]?.[0] as (prev: RuleSetsResponse) => RuleSetsResponse;
    expect(update({ ...listing, load_errors: {} }).load_errors).toEqual(listing.load_errors);
    expect(await refreshAfterSave("a", vi.fn())).toBeNull();
  });

  it("turns the success notice into a warning", () => {
    expect(warnIfIneffective({ kind: "success", text: "Saved." }, "It has no effect.")).toEqual({
      kind: "warning",
      text: "Saved. It has no effect.",
    });
    expect(warnIfIneffective({ kind: "success", text: "Saved." }, null)).toEqual({
      kind: "success",
      text: "Saved.",
    });
  });
});
