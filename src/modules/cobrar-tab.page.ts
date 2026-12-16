import { nox_view_list, type DomainRow, type KirletDataClient, type NoxUiNode } from "@opus-perpetuus/imperium-core-kit";
import { resumen } from "../domain/cobro.ts";
import { effective_settings } from "../domain/settings.ts";
import { boton, campo, formulario, insignia, md, money, stats, tarjeta } from "../ui/nodes.ts";

// ── Pestaña «Cobrar» de la cuenta (#512, UX v2) ──────────────────────────────────
// La cuenta de Marketo (cuenta.page.ts) la pinta en `?tab=cobrar`. Solo componentes del kit: nox.stats
// con los totales, nox.detail con las partidas, un form corto para cobrar (pesos; la API va en centavos)
// y los pagos en view-list. Precuenta e impresión del ticket son un botón cada uno.

const FORMAS = [
  { value: "efectivo", label: "Efectivo" },
  { value: "tarjeta", label: "Tarjeta" },
  { value: "transferencia", label: "Transferencia" },
];

/** Pesos del form («123.5», 123.5) → centavos enteros; vacío → undefined. */
export function pesos_a_centavos(v: unknown): number | undefined {
  if (v === undefined || v === null || String(v).trim() === "") return undefined;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : Number.NaN;
}

/** Cuerpo plano del form «Cobrar» → `pagos[]` de `pagar` (un pago). */
export function pago_de_form(b: Record<string, unknown>) {
  const monto_cents = pesos_a_centavos(b.monto);
  const propina_cents = pesos_a_centavos(b.propina);
  const recibido_cents = pesos_a_centavos(b.recibido);
  return [
    {
      forma: String(b.forma ?? "efectivo"),
      ...(monto_cents !== undefined ? { monto_cents } : {}),
      ...(propina_cents ? { propina_cents } : {}),
      ...(recibido_cents !== undefined && String(b.forma ?? "efectivo") === "efectivo" ? { recibido_cents } : {}),
    },
  ];
}

export async function build_cobrar_tab(data: KirletDataClient, check: DomainRow): Promise<NoxUiNode[]> {
  const id = String(check.id);
  const r = await resumen(data, id);
  const s = await effective_settings(data, String(check.branch_id ?? ""));
  const estado = String(r.check.estado_cuenta);
  const abierta = estado === "ocupada" || estado === "por_cobrar";
  const out: NoxUiNode[] = [
    stats(
      [
        { label: "Subtotal", value: money(r.subtotal_cents) },
        { label: "Pagado", value: money(r.pagado_cents) },
        ...(s.propinas_activas === true ? [{ label: "Propina", value: money(r.propina_cents) }] : []),
        { label: "Por cobrar", value: money(r.pendiente_cents) },
      ],
      "restaurante-cobro-resumen",
    ),
  ];
  const partidas = r.lines.map((l) => ({ id: String(l.id), label: `${Number(l.cantidad)} × ${String(l.product_name ?? l.product_id)}`, value: money(Math.round(Number(l.cantidad) * Number(l.precio_cents))) }));
  out.push(
    tarjeta("Partidas", `${partidas.length} platillo${partidas.length === 1 ? "" : "s"}`, [
      partidas.length
        ? ({ component: "nox.detail", props: { anchor: "restaurante-cobro-partidas", items: [...partidas, { id: "total", label: "Total", value: money(r.subtotal_cents), emphasis: true }] } } as NoxUiNode)
        : md("_La cuenta no tiene platillos confirmados._"),
    ], "restaurante-cobro-partidas-tarjeta"),
  );
  if (abierta && r.lines.length) {
    const acciones: NoxUiNode[] = [];
    if (estado === "ocupada") acciones.push(boton("Pedir precuenta", "POST", `rest-cobro/${id}/precuenta`, "restaurante-cobro-precuenta"));
    else acciones.push(boton("Imprimir precuenta", "POST", `rest-cobro/${id}/imprimir`, "restaurante-cobro-imprimir-precuenta", { body: { documento: "precuenta" } }));
    const sugeridas = Array.isArray(s.propinas_sugeridas) && s.propinas_activas === true ? ` Sugeridas: ${(s.propinas_sugeridas as number[]).map((p) => `${p}% = ${money(Math.round((r.pendiente_cents * p) / 100))}`).join(" · ")}.` : "";
    const fields: NoxUiNode[] = [
      campo("input-menu", "forma", "Forma de pago", { value: "efectivo", options: FORMAS, required: true }),
      campo("input-number", "monto", "Monto a cobrar ($)", { value: r.pendiente_cents / 100, min: 0, step: 0.01, required: true }),
      campo("input-number", "recibido", "Efectivo recibido ($)", { min: 0, step: 0.01, help: "Solo efectivo; vacío = exacto. Se calcula el cambio." }),
    ];
    if (s.propinas_activas === true) fields.push(campo("input-number", "propina", "Propina ($)", { min: 0, step: 0.01, help: `Aparte del monto.${sugeridas}` }));
    out.push(
      tarjeta("Cobrar", `Por cobrar ${money(r.pendiente_cents)}`, [
        ...acciones,
        formulario(`rest-cobro/${id}/pagar-form`, "restaurante-cobro-pagar", fields, "Cobrar", { confirm: "¿Registrar este pago?" }),
      ], "restaurante-cobro-tarjeta"),
    );
  } else if (estado === "pagada") {
    out.push(tarjeta("Cuenta pagada", "", [insignia("Pagada", "success"), boton("Imprimir ticket de venta", "POST", `rest-cobro/${id}/imprimir`, "restaurante-cobro-imprimir-ticket", { body: { documento: "ticket_venta" } })], "restaurante-cobro-tarjeta"));
  }
  if (r.pagos.length) {
    out.push(
      nox_view_list({
        anchor: "restaurante-cobro-pagos",
        rows: r.pagos.map((p) => ({
          _id: String(p.id),
          forma: String(p.forma),
          monto: money(Number(p.monto_cents ?? 0)),
          propina: money(Number(p.propina_cents ?? 0)),
          cambio: money(Number(p.cambio_cents ?? 0)),
          cuando: String(p.pagado_en ?? "").replace("T", " ").slice(0, 16),
        })),
        page_size: 10,
        search: false,
        empty: "Sin pagos",
        columns: [
          { key: "forma", label: "Forma", mobile: true, cells: [{ kind: "badge" }] },
          { key: "monto", label: "Monto", mobile: true },
          { key: "propina", label: "Propina", mobile: true },
          { key: "cambio", label: "Cambio" },
          { key: "cuando", label: "Cuándo" },
        ],
      }),
    );
  }
  return out;
}
