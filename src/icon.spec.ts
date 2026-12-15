import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import glyphs from "../vendor/kit/src/icons/subject-logo-glyphs.json";

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "manifest.json"), "utf8"));

describe("manifest.icon", () => {
  test("lleva el logo Coronium de Restaurante (label + paths, como Tienda)", () => {
    expect(manifest.icon?.label).toBe("Restaurante");
    expect(manifest.icon?.paths).toHaveLength(1);
    const d = /d="([^"]+)"/.exec((glyphs as Record<string, string>).restaurante)?.[1];
    expect(manifest.icon.paths[0]).toEqual({ d, paint: "fill" });
  });
});
