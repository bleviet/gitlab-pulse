import { describe, expect, it } from "vitest";
import { parseUploadPath, sanitizeGitLabHtml, sanitizeSvg } from "../gitlabHtml";

const ORIGIN = "https://gitlab.example.com";
const BASE = `${ORIGIN}/g/p/-/issues/2`;

function render(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = sanitizeGitLabHtml(html, BASE);
  return root;
}

describe("sanitizeGitLabHtml", () => {
  it("removes script tags and event handler attributes", () => {
    const root = render('<p>hi</p><script>alert(1)</script><img src="/x.png" onerror="alert(2)">');
    expect(root.querySelector("script")).toBeNull();
    expect(root.querySelector("img")?.hasAttribute("onerror")).toBe(false);
    expect(root.textContent).toBe("hi");
  });

  it("removes javascript: hrefs", () => {
    const root = render('<a href="javascript:alert(1)">bad</a>');
    expect(root.querySelector("a")?.getAttribute("href") ?? "").not.toContain("javascript");
  });

  it("resolves relative links and images against the GitLab origin", () => {
    const root = render('<a href="/g/p/-/issues/2">two</a><img src="/uploads/a.png">');
    expect(root.querySelector("a")?.getAttribute("href")).toBe(`${ORIGIN}/g/p/-/issues/2`);
    expect(root.querySelector("img")?.getAttribute("src")).toBe(`${ORIGIN}/uploads/a.png`);
  });

  it("uses data-src as the image source for lazy images", () => {
    const root = render('<img src="data:image/gif;base64,R0lGOD" data-src="/uploads/real.png">');
    expect(root.querySelector("img")?.getAttribute("src")).toBe(`${ORIGIN}/uploads/real.png`);
  });

  it("keeps fragment links on the issue page", () => {
    const root = render('<a href="#note_5">jump</a>');
    expect(root.querySelector("a")?.getAttribute("href")).toBe(`${BASE}#note_5`);
  });

  it("does not copy a javascript: data-src into src", () => {
    const root = render('<img src="/uploads/ph.png" data-src="javascript:alert(1)">');
    expect(root.querySelector("img")?.getAttribute("src")).toBe(`${ORIGIN}/uploads/ph.png`);
  });

  it("drops upload attributes supplied by the source HTML", () => {
    const root = render(
      '<img src="https://other.example/a.png" data-upload-secret="../../x" data-upload-filename="f" data-fallback-src="https://evil.example/x">',
    );
    const img = root.querySelector("img");
    expect(img?.hasAttribute("data-upload-secret")).toBe(false);
    expect(img?.hasAttribute("data-upload-filename")).toBe(false);
    expect(img?.hasAttribute("data-fallback-src")).toBe(false);
  });

  it("removes inline styles", () => {
    const root = render('<p style="position:fixed;inset:0">x</p>');
    expect(root.querySelector("p")?.hasAttribute("style")).toBe(false);
  });

  it("opens every link in a new tab without opener access", () => {
    const root = render('<a href="https://example.com">a</a><a href="/rel">b</a>');
    const links = Array.from(root.querySelectorAll("a"));
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });
});

const SECRET = "0123456789abcdef0123456789abcdef";

describe("parseUploadPath", () => {
  it("parses the three GitLab upload path shapes", () => {
    expect(parseUploadPath(`${ORIGIN}/g/p/uploads/${SECRET}/shot.png`)).toEqual({
      secret: SECRET,
      filename: "shot.png",
    });
    expect(parseUploadPath(`${ORIGIN}/-/project/42/uploads/${SECRET}/shot.png`)).toEqual({
      secret: SECRET,
      filename: "shot.png",
    });
    expect(parseUploadPath(`${ORIGIN}/uploads/${SECRET}/my%20caf%C3%A9.png`)).toEqual({
      secret: SECRET,
      filename: "my café.png",
    });
  });

  it("rejects other paths, short secrets and extra segments", () => {
    expect(parseUploadPath(`${ORIGIN}/g/p/-/issues/2`)).toBeNull();
    expect(parseUploadPath(`${ORIGIN}/uploads/${SECRET.slice(1)}/a.png`)).toBeNull();
    expect(parseUploadPath(`${ORIGIN}/uploads/${SECRET}/a/b.png`)).toBeNull();
    expect(parseUploadPath("not a url")).toBeNull();
  });
});

describe("sanitizeGitLabHtml uploads", () => {
  it("rewrites same-origin upload images for the authenticated proxy", () => {
    const root = render(
      `<a href="/g/p/uploads/${SECRET}/a.png"><img class="lazy" data-src="/g/p/uploads/${SECRET}/a.png"></a>`,
    );
    const img = root.querySelector("img");
    expect(img?.hasAttribute("src")).toBe(false);
    expect(img?.getAttribute("data-upload-secret")).toBe(SECRET);
    expect(img?.getAttribute("data-upload-filename")).toBe("a.png");
    expect(img?.getAttribute("data-fallback-src")).toBe(`${ORIGIN}/g/p/uploads/${SECRET}/a.png`);
    expect(root.querySelector("a")?.getAttribute("href")).toBe(
      `${ORIGIN}/g/p/uploads/${SECRET}/a.png`,
    );
  });

  it("leaves upload-looking images on another origin alone", () => {
    const url = `https://cdn.example.org/uploads/${SECRET}/a.png`;
    const img = render(`<img src="${url}">`).querySelector("img");
    expect(img?.getAttribute("src")).toBe(url);
    expect(img?.hasAttribute("data-upload-secret")).toBe(false);
  });

  it("rewrites same-origin SVG upload images for the authenticated proxy", () => {
    const root = render(
      `<a href="/g/p/uploads/${SECRET}/arch.svg"><img class="lazy" data-src="/g/p/uploads/${SECRET}/arch.svg"></a>`,
    );
    const img = root.querySelector("img");
    expect(img?.getAttribute("data-upload-secret")).toBe(SECRET);
    expect(img?.getAttribute("data-upload-filename")).toBe("arch.svg");
  });
});

describe("SVG sanitization", () => {
  it("strips scripts, event handlers, and foreignObject from uploaded SVGs", () => {
    const dirty =
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><foreignObject><div>x</div></foreignObject><rect width="10" height="10"/></svg>';
    const clean = sanitizeSvg(dirty);
    expect(clean).toContain("<rect");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("foreignObject");
  });

  it("keeps SVG styles and text while stripping scripts and event handlers", () => {
    const dirty =
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.n{fill:#eee}</style><g><text>Node A</text><script>alert(1)</script><rect onclick="alert(2)" width="10" height="10"/></g></svg>';
    const clean = sanitizeSvg(dirty);
    expect(clean).toContain("<style>.n{fill:#eee}</style>");
    expect(clean).toContain("Node A");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onclick");
  });
});
