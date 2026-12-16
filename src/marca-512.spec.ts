import { describe, expect, test } from "bun:test";
import { hora_local, accion_txt } from "./modules/captura.defs.ts";
import { marca_de_fila } from "./domain/marca.ts";

describe("#512 marca de prueba, hora y textos", () => {
  test("lo que cuelga de una cuenta de prueba hereda feature_map_test", () => {
    expect(marca_de_fila({ feature_map_test: true })).toEqual({ feature_map_test: true });
    expect(marca_de_fila({ feature_map_test: false })).toEqual({});
    expect(marca_de_fila(null)).toEqual({});
  });
  test("la bitácora usa hora de México y textos en español", () => {
    expect(hora_local("2026-12-16T01:15:20.972Z")).toBe("15/12/2026 19:15");
    expect(hora_local("")).toBe("");
    expect(accion_txt("agregar")).toBe("Platillo agregado");
    expect(accion_txt("otra_cosa")).toBe("otra cosa");
  });
});
