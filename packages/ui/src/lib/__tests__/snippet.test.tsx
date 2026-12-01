import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IssueSnippet } from "../../components/IssueSnippet";
import { parseSnippet } from "../snippet";

describe("parseSnippet", () => {
  it("splits plain and marked parts", () => {
    expect(parseSnippet("…a \u0002hit\u0003 b \u0002two\u0003")).toEqual([
      { text: "…a ", mark: false },
      { text: "hit", mark: true },
      { text: " b ", mark: false },
      { text: "two", mark: true },
    ]);
  });

  it("drops stray markers", () => {
    expect(parseSnippet("a\u0003b\u0002")).toEqual([
      { text: "a", mark: false },
      { text: "b", mark: false },
    ]);
  });
});

describe("IssueSnippet", () => {
  it("renders hits as mark elements", () => {
    const { container } = render(<IssueSnippet snippet={"the \u0002gate\u0003way"} />);
    expect(container.querySelector(".issue-snippet")).toHaveTextContent("the gateway");
    expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["gate"]);
  });

  it("keeps markup in a description as text", () => {
    const { container } = render(
      <IssueSnippet snippet={'<img src=x onerror=alert(1)> \u0002<b>bold</b>\u0003'} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("mark")?.textContent).toBe("<b>bold</b>");
    expect(container).toHaveTextContent("<img src=x onerror=alert(1)>");
  });
});
