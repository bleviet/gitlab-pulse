import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LabelPill } from "../../components/LabelPill";

describe("LabelPill", () => {
  it("renders an ordinary label as one pill on its colour", () => {
    const { container } = render(<LabelPill name="bug" color="#d9534f" textColor="#ffffff" />);

    const pill = container.querySelector<HTMLElement>(".label-pill");
    expect(pill).toHaveTextContent("bug");
    expect(pill?.classList.contains("label-pill-scoped")).toBe(false);
    expect(pill?.style.getPropertyValue("--label-color")).toBe("#d9534f");
    expect(pill?.style.getPropertyValue("--label-text")).toBe("#ffffff");
  });

  it("renders a scoped label as two parts with the accessible text 'scope: value'", () => {
    const { container } = render(<LabelPill name="type::bug" color="#d9534f" textColor="#ffffff" />);

    expect(screen.getByText("type: bug")).toBeInTheDocument();
    expect(container.querySelector(".label-pill-scope")).toHaveTextContent("type");
    expect(container.querySelector(".label-pill-value")).toHaveTextContent("bug");
    expect(container.querySelector<HTMLElement>(".label-pill-scoped")?.style.getPropertyValue("--label-color")).toBe(
      "#d9534f",
    );
  });

  it("shows nested scopes whole in the scope part", () => {
    const { container } = render(<LabelPill name="team::core::bug" />);

    expect(container.querySelector(".label-pill-scope")).toHaveTextContent("team::core");
    expect(container.querySelector(".label-pill-value")).toHaveTextContent("bug");
    expect(screen.getByText("team::core: bug")).toBeInTheDocument();
  });

  it("falls back to the neutral surface for a label GitLab has no colour for", () => {
    const { container } = render(<LabelPill name="mystery" />);

    expect(container.querySelector<HTMLElement>(".label-pill")?.style.getPropertyValue("--label-color")).toBe("");
  });

  it("is the containing block of its hidden accessible text", () => {
    // The text is absolutely positioned. Without a positioned pill it escapes
    // the issue table's scroll area and makes the whole page scrollable.
    const css = readFileSync(join(__dirname, "../../styles/global.css"), "utf8");
    const rule = /(?:^|\n)\.label-pill\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/position:\s*relative;/);
  });
});
