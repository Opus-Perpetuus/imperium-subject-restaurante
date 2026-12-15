import type { KirletDataClient, NoxServices } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";

/** Siembra mínima: un área y cuatro mesas de ejemplo, y las estaciones cocina y barra. */
export async function seed_demo(ctx: { data: KirletDataClient; nox: NoxServices; technical_id: string }): Promise<void> {
  if ((await ctx.data.count("rest_area")) > 0) return;
  const ts = now_iso();
  const area = await ctx.data.insert("rest_area", { id: new_id("rare"), name: "Salón", orden: 0, is_active: true, created_at: ts, updated_at: ts });
  for (let n = 1; n <= 4; n++) {
    await ctx.data.insert("rest_table", {
      id: new_id("rtab"),
      area_id: area.id,
      name: `Mesa ${n}`,
      capacity: 4,
      shape: "cuadrada",
      is_active: true,
      estado_cuenta_actual: "libre",
      created_at: ts,
      updated_at: ts,
    });
  }
  for (const [i, name] of ["Cocina", "Barra"].entries()) {
    await ctx.data.insert("rest_station", { id: new_id("rstn"), name, orden: i, pantalla: false, is_active: true, created_at: ts, updated_at: ts });
  }
}
