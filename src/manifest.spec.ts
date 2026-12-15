import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SUBJECT } from "./subject.ts";

test("manifest.json está al día con define_subject (corre `bun run manifest:emit`)", () => {
  const disk = JSON.parse(readFileSync(join(import.meta.dir, "..", "manifest.json"), "utf8"));
  expect(disk).toEqual(JSON.parse(JSON.stringify(SUBJECT.manifest())));
  expect(disk.technicalId).toBe("subject-restaurante");
  expect(disk.public.pages.length).toBeGreaterThan(0);
});
