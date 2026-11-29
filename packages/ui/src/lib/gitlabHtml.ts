import DOMPurify from "dompurify";

function resolveUrl(value: string, baseUrl: string): string {
  try {
    return new URL(value, baseUrl).href;
  } catch {
    return value;
  }
}

// Set by sanitizeGitLabHtml itself; never accepted from GitLab's HTML.
const UPLOAD_ATTRS = ["data-upload-secret", "data-upload-filename", "data-fallback-src"];

function isWebUrl(value: string): boolean {
  return value.startsWith("http://") || value.startsWith("https://");
}

const UPLOAD_PATH = /\/uploads\/([0-9a-f]{32})\/([^/]+)$/;

export function parseUploadPath(url: string): { secret: string; filename: string } | null {
  try {
    const match = UPLOAD_PATH.exec(new URL(url).pathname);
    if (!match) return null;
    return { secret: match[1], filename: decodeURIComponent(match[2]) };
  } catch {
    return null;
  }
}

function isSameOrigin(url: string, baseUrl: string): boolean {
  try {
    return new URL(url).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

export function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["foreignObject", "script", "iframe", "object", "embed"],
  });
}

export function sanitizeGitLabHtml(html: string, baseUrl: string): string {
  const body = DOMPurify.sanitize(html, { RETURN_DOM: true, FORBID_ATTR: ["style", ...UPLOAD_ATTRS] });

  body.querySelectorAll("img[data-src]").forEach((img) => {
    const lazySrc = resolveUrl(img.getAttribute("data-src") ?? "", baseUrl);
    if (isWebUrl(lazySrc)) img.setAttribute("src", lazySrc);
  });
  body.querySelectorAll("[href]").forEach((el) => {
    el.setAttribute("href", resolveUrl(el.getAttribute("href") ?? "", baseUrl));
  });
  body.querySelectorAll("[src]").forEach((el) => {
    el.setAttribute("src", resolveUrl(el.getAttribute("src") ?? "", baseUrl));
  });
  body.querySelectorAll("img[src]").forEach((img) => {
    const src = img.getAttribute("src") ?? "";
    const upload = isSameOrigin(src, baseUrl) ? parseUploadPath(src) : null;
    if (!upload) return;
    img.removeAttribute("src");
    img.setAttribute("data-upload-secret", upload.secret);
    img.setAttribute("data-upload-filename", upload.filename);
    img.setAttribute("data-fallback-src", src);
  });
  body.querySelectorAll("a").forEach((a) => {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
  });

  return body.innerHTML;
}
