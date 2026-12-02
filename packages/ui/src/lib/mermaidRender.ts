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
  const id = `insights-mermaid-${++renderCounter}`;
  const { svg } = await mermaid.render(id, source);
  return sanitizeSvg(svg);
}

function parseSvgSize(svg: SVGSVGElement): { width: number; height: number } {
  const vb = svg.getAttribute("viewBox");
  if (vb) {
    const parts = vb
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      return { width: parts[2], height: parts[3] };
    }
  }
  const rect = svg.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    return { width: rect.width, height: rect.height };
  }
  const w = Number.parseFloat(svg.getAttribute("width") ?? "");
  const h = Number.parseFloat(svg.getAttribute("height") ?? "");
  if (w > 0 && h > 0) return { width: w, height: h };
  return { width: 800, height: 450 };
}

export function buildMermaidPreviewSvg(figure: HTMLElement): string | null {
  const svgEl = figure.querySelector<SVGSVGElement>("svg");
  if (!svgEl) return null;
  const { width: vbW, height: vbH } = parseSvgSize(svgEl);
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  if (!clone.getAttribute("viewBox")) {
    clone.setAttribute("viewBox", `0 0 ${vbW} ${vbH}`);
  }
  const maxW = Math.max(320, (window.innerWidth || 1280) * 0.88);
  const maxH = Math.max(240, (window.innerHeight || 800) * 0.8);
  const scale = Math.min(maxW / vbW, maxH / vbH, 2);
  const displayW = Math.max(1, Math.round(vbW * scale));
  const displayH = Math.max(1, Math.round(vbH * scale));
  clone.setAttribute("width", String(displayW));
  clone.setAttribute("height", String(displayH));
  clone.style.removeProperty("max-width");
  clone.style.width = `${displayW}px`;
  clone.style.height = `${displayH}px`;

  let markup = clone.outerHTML;
  const origId = svgEl.getAttribute("id");
  if (origId) {
    markup = markup.split(origId).join(`${origId}-preview`);
  }
  return markup;
}
