import { describe, expect, it } from "vitest";
import { assigneeBadge } from "../assigneeBadge";

const names = new Map([["bob", "Bob Example"]]);

describe("assigneeBadge", () => {
  it("uses the name when it is known", () => {
    expect(assigneeBadge("bob", names)).toEqual({ initials: "BE", label: "Assignee: Bob Example (@bob)" });
  });

  it("falls back to the parts of the username", () => {
    const initialsOf = (username: string) => assigneeBadge(username, names)?.initials;
    expect(initialsOf("emery.cohen")).toBe("EC");
    expect(initialsOf("harper_morgan")).toBe("HM");
    expect(initialsOf("anna-lena")).toBe("AL");
    expect(initialsOf("carol")).toBe("C");
    expect(initialsOf("tobymorgan42")).toBe("T");
    expect(initialsOf("jo.42.smith")).toBe("JS");
    expect(initialsOf("a.b.c")).toBe("AC");
  });

  it("labels a username-only badge", () => {
    expect(assigneeBadge("emery.cohen", names)?.label).toBe("Assignee: @emery.cohen");
  });

  it("gives no badge when unassigned or empty", () => {
    expect(assigneeBadge("Unassigned", names)).toBeNull();
    expect(assigneeBadge("", names)).toBeNull();
    expect(assigneeBadge("  ", names)).toBeNull();
    expect(assigneeBadge(null, names)).toBeNull();
    expect(assigneeBadge(undefined, names)).toBeNull();
  });
});
