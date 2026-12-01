import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";
import { clearGitLabCache } from "../lib/api";

beforeEach(() => {
  clearGitLabCache();
});
