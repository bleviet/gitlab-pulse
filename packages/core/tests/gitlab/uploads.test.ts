import { describe, expect, it } from "vitest";

import { resolveImageMediaType, sniffImageMediaType } from "../../src/gitlab/uploads.js";

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const ascii = (value: string): number[] => Array.from(value, (c) => c.charCodeAt(0));

const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10);
const GIF = bytes(...ascii("GIF89a"), 1, 0);
const WEBP = bytes(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP"), 0);
const SVG = text('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');
const SVG_WITH_PROLOG = text(
  '﻿<?xml version="1.0" encoding="UTF-8"?>\n<!-- made by hand -->\n' +
    '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd">\n<svg viewBox="0 0 1 1"></svg>',
);

describe("sniffImageMediaType", () => {
  it.each([
    ["PNG", PNG, "a.png", "image/png"],
    ["JPEG", JPEG, "a.jpg", "image/jpeg"],
    ["GIF", GIF, "a.gif", "image/gif"],
    ["WebP", WEBP, "a.webp", "image/webp"],
    ["BMP", bytes(...ascii("BM"), 0, 0), "a.bmp", "image/bmp"],
    ["AVIF", bytes(0, 0, 0, 0, ...ascii("ftypavif")), "a.avif", "image/avif"],
    ["SVG", SVG, "a.svg", "image/svg+xml"],
    ["SVG with XML prolog, BOM and DOCTYPE", SVG_WITH_PROLOG, "A.SVG", "image/svg+xml"],
  ])("detects %s", (_name, content, filename, expected) => {
    expect(sniffImageMediaType(content, filename)).toBe(expected);
  });

  it("detects by content, not by extension", () => {
    expect(sniffImageMediaType(PNG, "photo.jpg")).toBe("image/png");
  });

  it("rejects SVG content under a non-svg filename", () => {
    expect(sniffImageMediaType(SVG, "diagram.png")).toBeNull();
  });

  it("rejects an .svg file that is not SVG", () => {
    expect(sniffImageMediaType(text("<html><svg></svg></html>"), "x.svg")).toBeNull();
    expect(sniffImageMediaType(text("hello"), "x.svg")).toBeNull();
  });

  it("rejects a RIFF container that is not WebP and short inputs", () => {
    expect(sniffImageMediaType(bytes(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVE")), "a.webp")).toBeNull();
    expect(sniffImageMediaType(bytes(), "a.png")).toBeNull();
  });
});

describe("resolveImageMediaType", () => {
  it("trusts an upstream image type, ignoring parameters and case", () => {
    expect(resolveImageMediaType(PNG, "Image/PNG; charset=binary", "a.png")).toBe("image/png");
  });

  it.each(["", "application/octet-stream", "binary/octet-stream"])(
    "sniffs bytes for generic type %j",
    (contentType) => {
      expect(resolveImageMediaType(JPEG, contentType, "a.bin")).toBe("image/jpeg");
      expect(resolveImageMediaType(text("MZ executable"), contentType, "a.png")).toBeNull();
    },
  );

  it("accepts SVG served as text/plain only for .svg names with an svg root", () => {
    expect(resolveImageMediaType(SVG, "text/plain", "a.svg")).toBe("image/svg+xml");
    expect(resolveImageMediaType(text("plain words"), "text/plain", "a.svg")).toBeNull();
    expect(resolveImageMediaType(SVG, "text/plain", "a.txt")).toBeNull();
  });

  it("rejects spoofed extensions served with non-image types", () => {
    expect(resolveImageMediaType(text("<script>alert(1)</script>"), "text/html", "evil.png")).toBeNull();
    expect(resolveImageMediaType(PNG, "application/pdf", "a.png")).toBeNull();
  });
});
