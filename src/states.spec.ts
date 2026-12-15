import { describe, expect, test } from "bun:test";
import { derive_service_state, status_view_map, status_of, DEFAULT_STATUS_DEFS } from "./domain/statuses.ts";
import { PROFILES, SETTINGS_SPEC, SettingError, defaults, validate_setting } from "./domain/settings.ts";

const L = (estado_linea: string, cambio_pendiente = false) => ({ estado_linea, cambio_pendiente });

describe("estado de servicio derivado (plan §5)", () => {
  test("sin líneas confirmadas = sin atender (borrador y cancelado no cuentan)", () => {
    expect(derive_service_state([])).toBe("sin_atender");
    expect(derive_service_state([L("borrador"), L("cancelado")])).toBe("sin_atender");
  });
  test("alguna pendiente = pedido tomado; alguna en preparación = en preparación", () => {
    expect(derive_service_state([L("pendiente")])).toBe("pedido_tomado");
    expect(derive_service_state([L("pendiente"), L("en_preparacion")])).toBe("en_preparacion");
  });
  test("edición sin atender = con cambios (gana a en preparación)", () => {
    expect(derive_service_state([L("en_preparacion", true), L("en_preparacion")])).toBe("con_cambios");
  });
  test("todas listas = listo; todas entregadas = servido; mezcla listo/entregado = listo", () => {
    expect(derive_service_state([L("listo"), L("listo")])).toBe("listo");
    expect(derive_service_state([L("listo"), L("entregado")])).toBe("listo");
    expect(derive_service_state([L("entregado"), L("entregado"), L("cancelado")])).toBe("servido");
  });
});

describe("estados configurables", () => {
  test("hay estados de fábrica para los tres niveles y se pueden renombrar y recolorear", () => {
    for (const tipo of ["cuenta", "servicio", "linea"]) expect(DEFAULT_STATUS_DEFS.some((d) => d.tipo === tipo)).toBe(true);
    const m = status_view_map([{ tipo: "cuenta", clave: "ocupada", nombre: "Con clientes", color: "#c0392b", icono: "user" }]);
    expect(status_of(m, "cuenta", "ocupada")).toMatchObject({ nombre: "Con clientes", color: "#c0392b", icono: "user", tone: "danger" });
    expect(status_of(m, "cuenta", "libre").nombre).toBe("Libre");
    expect(status_of(m, "cuenta", "no_existe").tone).toBe("neutral");
  });
});

describe("ajustes y modos de operación", () => {
  test("todo ajuste tiene valor de fábrica válido", () => {
    for (const [k, v] of Object.entries(defaults())) expect(validate_setting(k, v)).toEqual(v);
  });
  test("los pedidos públicos y la impresión manual arrancan como pide el plan", () => {
    const d = defaults();
    expect(d.impresion_manual).toBe(true);
    expect(d.qr_autoconfirmar).toBe(false);
    expect(d.api_publica_activa).toBe(false);
    expect(d.whatsapp_proveedor).toBe("ninguno");
  });
  test("rechaza tipos y opciones inválidas", () => {
    expect(() => validate_setting("modo_servicio", "volando")).toThrow(SettingError);
    expect(() => validate_setting("mesas_activas", "si")).toThrow(SettingError);
    expect(() => validate_setting("api_limite_por_minuto", 0)).toThrow(SettingError);
    expect(() => validate_setting("nada", 1)).toThrow(SettingError);
  });
  test("cada perfil usa solo ajustes y valores válidos", () => {
    for (const p of Object.values(PROFILES)) for (const [k, v] of Object.entries(p.values)) expect(validate_setting(k, v)).toEqual(v);
    expect(Object.keys(PROFILES).length).toBe(5);
    expect(Object.keys(SETTINGS_SPEC)).toContain("whatsapp_proveedor");
  });
});
