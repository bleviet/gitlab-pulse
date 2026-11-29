import { sanitizeSvg } from "./gitlabHtml";

const MERMAID_CODE_SELECTOR =
  'pre[data-canonical-lang="mermaid"] > code, pre > code.js-render-mermaid, pre > code.language-mermaid';

let renderCounter = 0;

export interface MermaidBlock {
  container: HTMLElement;
  source: string;
}

export function findMermaidBlocks(root: HTMLElement): MermaidBlock[] {
  const seen = new Set<HTMLElement>();
  const blocks: MermaidBlock[] = [];
  root.querySelectorAll<HTMLElement>(MERMAID_CODE_SELECTOR).forEach((code) => {
    const pre = code.closest("pre");
    if (!pre || seen.has(pre)) return;
    seen.add(pre);
    const source = (code.textContent ?? "").trim();
    if (!source) return;
    blocks.push({ container: pre, source });
  });
  return blocks;
}

export async function renderMermaidSvg(
  source: string,
  theme: "default" | "dark",
): Promise<string> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme,
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    suppressErrorRendering: true,
  });
  const id = `pulse-mermaid-${++renderCounter}`;
  const { svg } = await mermaid.render(id, source);
  return sanitizeSvg(svg);
}
