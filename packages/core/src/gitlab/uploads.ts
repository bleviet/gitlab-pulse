/**
 * Content-type sniffing for GitLab upload proxying. Port of
 * `_sniff_image_media_type` / `_resolve_image_media_type` in
 * `app/dashboard/issues_api.py`.
 */

export const IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/svg+xml",
]);

const GENERIC_UPLOAD_TYPES: ReadonlySet<string> = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
]);

const SVG_SNIFF_BYTES = 4096;

const WS = "[ \\t\\n\\r\\f\\v]";
/** Matches the prolog an SVG document may carry before its root element. */
const SVG_PREFIX_RE = new RegExp(
  `^(?:\\xef\\xbb\\xbf)?${WS}*(?:<\\?xml[^>]*\\?>${WS}*)?(?:<!--.*?-->${WS}*)*` +
    `(?:<!DOCTYPE${WS}+svg[^>]*>${WS}*)?<svg[${WS.slice(1, -1)}>]`,
  "is",
);

function startsWith(content: Uint8Array, prefix: readonly number[], offset = 0): boolean {
  return prefix.every((byte, i) => content[offset + i] === byte);
}

function ascii(text: string): number[] {
  return Array.from(text, (c) => c.charCodeAt(0));
}

function isSvg(content: Uint8Array): boolean {
  let head = "";
  for (const byte of content.subarray(0, SVG_SNIFF_BYTES)) head += String.fromCharCode(byte);
  return SVG_PREFIX_RE.test(head);
}

/** Identifies supported image types by magic bytes (or the SVG root element). */
export function sniffImageMediaType(content: Uint8Array, filename: string): string | null {
  if (startsWith(content, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(content, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(content, ascii("GIF87a")) || startsWith(content, ascii("GIF89a"))) {
    return "image/gif";
  }
  if (
    content.length >= 12 &&
    startsWith(content, ascii("RIFF")) &&
    startsWith(content, ascii("WEBP"), 8)
  ) {
    return "image/webp";
  }
  if (
    content.length >= 12 &&
    startsWith(content, ascii("ftyp"), 4) &&
    (startsWith(content, ascii("avif"), 8) || startsWith(content, ascii("avis"), 8))
  ) {
    return "image/avif";
  }
  if (startsWith(content, ascii("BM"))) return "image/bmp";
  if (filename.toLowerCase().endsWith(".svg") && isSvg(content)) return "image/svg+xml";
  return null;
}

/**
 * Returns an allowed image media type from the upstream header or magic
 * bytes, or null when the payload is not a supported image.
 *
 * GitLab serves disk-backed uploads as `application/octet-stream` (and
 * sometimes SVG as `text/plain`), so generic types fall back to sniffing.
 */
export function resolveImageMediaType(
  content: Uint8Array,
  contentType: string,
  filename: string,
): string | null {
  const upstream = (contentType.split(";", 1)[0] ?? "").trim().toLowerCase();
  if (IMAGE_MEDIA_TYPES.has(upstream)) return upstream;
  if (GENERIC_UPLOAD_TYPES.has(upstream)) return sniffImageMediaType(content, filename);
  if (upstream === "text/plain" && filename.toLowerCase().endsWith(".svg")) {
    return isSvg(content) ? "image/svg+xml" : null;
  }
  return null;
}
