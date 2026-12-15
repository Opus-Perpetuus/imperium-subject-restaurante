import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { create_public_order, find_by_folio } from "../domain/public-orders.ts";
import { load_menu, type MenuItem } from "../domain/menu.ts";
import { effective_settings } from "../domain/settings.ts";
import { normalize_header } from "../domain/importar.ts";
import type { IncomingMessage, MessagingProvider } from "./provider.ts";

/**
 * Bot de WhatsApp para tomar pedidos (plan #497, fase 3). Habla por la interfaz `MessagingProvider`,
 * así que sirve igual con Meta, un hub propio o el adaptador falso de pruebas.
 * Conversación guiada y sin IA: menú → carrito → «confirmar» → para llevar o a domicilio → datos → SÍ.
 * El pedido entra por `create_public_order` (canal `whatsapp`), igual que cualquier pedido público.
 */

type CartLine = { producto_id: string; nombre: string; cantidad: number; precio_cents: number };
type Session = DomainRow & { carrito: CartLine[] };

const MAX_TEXT = 1000;
const MAX_LINES = 30;
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const clean = (s: string) => normalize_header(s);

function ordered_menu(menu: MenuItem[]): MenuItem[] {
  return [...menu].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
}

export function menu_text(menu: MenuItem[]): string[] {
  const items = ordered_menu(menu);
  if (items.length === 0) return ["Por ahora no tenemos platillos disponibles."];
  const chunks: string[] = [];
  let cur = "";
  let cat = "";
  items.forEach((m, i) => {
    let block = "";
    if (m.category !== cat) {
      cat = m.category;
      block += `\n*${cat}*\n`;
    }
    block += `${i + 1}. ${m.name} — ${money(m.price_cents)}\n`;
    if (cur.length + block.length > 3000) {
      chunks.push(cur.trim());
      cur = "";
    }
    cur += block;
  });
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

const HELP = "Puedes escribir: *menú*, el platillo con su cantidad (ej. «2 tacos y 1 flan» o «#3 x2»), *carrito*, *quitar tacos*, *confirmar*, *estado* o *cancelar*. Para hablar con una persona escribe *ayuda*.";

function cart_text(cart: CartLine[]): string {
  if (cart.length === 0) return "Tu carrito está vacío. Escribe *menú* para ver los platillos.";
  const total = cart.reduce((s, l) => s + l.cantidad * l.precio_cents, 0);
  return `Tu pedido:\n${cart.map((l) => `• ${l.cantidad} × ${l.nombre} — ${money(l.cantidad * l.precio_cents)}`).join("\n")}\n*Total: ${money(total)}*`;
}

/** Busca platillos por nombre: todas las palabras (sin plural) deben aparecer. */
function find_items(menu: MenuItem[], query: string): MenuItem[] {
  const words = clean(query)
    .split(" ")
    .filter((w) => w.length > 1 && !["de", "la", "el", "los", "las", "un", "una", "unos", "unas", "con", "para"].includes(w))
    .map((w) => w.replace(/(es|s)$/, ""));
  if (words.length === 0) return [];
  const exact = menu.filter((m) => clean(m.name) === clean(query));
  if (exact.length === 1) return exact;
  return menu.filter((m) => {
    const n = clean(m.name);
    return words.every((w) => n.includes(w));
  });
}

type Parsed = { adds: Array<{ item: MenuItem; cantidad: number }>; notes: string[] };

/** «2 tacos y 1 flan», «#3 x2», «3» (número del menú), «quiero 2 horchatas». */
export function parse_order_text(text: string, menu: MenuItem[]): Parsed {
  const sorted = ordered_menu(menu);
  const out: Parsed = { adds: [], notes: [] };
  const body = text.replace(/^(hola[,!. ]*)?(quiero|quisiera|me das|dame|me pones|ponme|agrega|agregar|anade|añade|pido|ordenar|pedir)\s+/i, "");
  const parts = body.split(/\s*(?:,|\+|;|\n|\sy\s)\s*/i).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    let m = part.match(/^#?(\d{1,3})\s*(?:[x×]\s*(\d{1,2}))?$/i);
    if (m && (part.startsWith("#") || m[2] || sorted[Number(m[1]) - 1])) {
      const item = sorted[Number(m[1]) - 1];
      if (!item) out.notes.push(`No existe el número ${m[1]} en el menú.`);
      else out.adds.push({ item, cantidad: m[2] ? Number(m[2]) : 1 });
      continue;
    }
    m = part.match(/^(?:#?(\d{1,3})\s*[x×]?\s+)?(.+?)(?:\s+[x×]\s*(\d{1,2}))?$/i);
    if (!m) continue;
    let qty = m[1] ? Number(m[1]) : m[3] ? Number(m[3]) : 1;
    const name = m[2]!.trim().slice(0, 40);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
      out.notes.push(`La cantidad de «${name}» debe ser de 1 a 99.`);
      continue;
    }
    const found = find_items(sorted, name);
    if (found.length === 1) out.adds.push({ item: found[0]!, cantidad: qty });
    else if (found.length === 0) out.notes.push(`No encontré «${name}» en el menú.`);
    else out.notes.push(`«${name}» puede ser: ${found.slice(0, 5).map((f) => `#${sorted.indexOf(f) + 1} ${f.name}`).join(", ")}. Dime el número (ej. «#${sorted.indexOf(found[0]!) + 1} x${qty}»).`);
    qty = 1;
  }
  return out;
}

async function load_session(data: KirletDataClient, branch_id: string, telefono: string): Promise<Session> {
  const row = await data.findOne("rest_wa_session", { branch_id, telefono });
  if (row) return { ...row, carrito: (Array.isArray(row.carrito) ? row.carrito : []) as CartLine[] };
  const ts = now_iso();
  const created = await data.insert("rest_wa_session", { id: new_id("rwas"), branch_id, telefono, paso: "inicio", carrito: [], created_at: ts, updated_at: ts });
  return { ...created, carrito: [] };
}

async function save(data: KirletDataClient, s: Session, patch: Record<string, unknown>): Promise<Session> {
  const saved = (await data.update("rest_wa_session", { id: String(s.id) }, { ...patch, updated_at: now_iso() })) ?? s;
  return { ...saved, carrito: (Array.isArray(saved.carrito) ? saved.carrito : []) as CartLine[] };
}

function digits(from: string): string {
  return String(from).replace(/\D/g, "");
}

export type BotContext = { branch_id: string; menu_url?: string };

/** Procesa un mensaje entrante y devuelve (y envía) las respuestas. */
export async function handle_incoming(data: KirletDataClient, provider: MessagingProvider, msg: IncomingMessage, ctx: BotContext): Promise<string[]> {
  const telefono = digits(msg.from);
  const replies: string[] = [];
  const reply = (t: string) => void replies.push(t);
  if (!telefono) return replies;
  const text = String(msg.text ?? "").trim().slice(0, MAX_TEXT);
  const low = clean(text);
  const settings = await effective_settings(data, ctx.branch_id);
  let s = await load_session(data, ctx.branch_id, telefono);
  const menu = await load_menu(ctx.branch_id);
  const sorted = ordered_menu(menu);

  const send_all = async () => {
    for (const r of replies) await provider.send_text(msg.from, r);
    const ts = now_iso();
    for (const r of replies) await data.insert("rest_wa_message", { id: new_id("rwam"), branch_id: ctx.branch_id, telefono, direccion: "salida", texto: r, provider_id: null, proveedor: provider.name, created_at: ts, updated_at: ts });
    return replies;
  };

  s = await save(data, s, { ultimo_mensaje_id: msg.provider_id, ultimo_mensaje_en: msg.timestamp });

  // Una persona atiende: el bot calla hasta que escriban «bot» o «menú».
  if (s.paso === "humano") {
    if (!["bot", "menu", "inicio"].includes(low)) return send_all();
    s = await save(data, s, { paso: "inicio" });
  }

  if (!text) {
    reply("Solo puedo leer mensajes de texto. " + HELP);
    return send_all();
  }

  const greeting = String(settings.whatsapp_bot_bienvenida || "").trim() || "¡Hola! Soy el asistente para pedidos.";

  // Pasos con respuesta guiada.
  if (s.paso === "tipo") {
    if (["cancelar", "no", "salir", "cancel"].includes(low)) {
      s = await save(data, s, { paso: "inicio" });
      reply("Listo, seguimos con tu carrito. " + HELP);
      return send_all();
    }
    const llevar = settings.para_llevar_activo === true;
    const domicilio = settings.domicilio_activo === true;
    const pick = /^(1|llevar|para llevar|recoger|recojo|paso)/.test(low) && llevar ? "para_llevar" : /^(2|domicilio|a domicilio|envio|enviar|entrega)/.test(low) && domicilio ? "delivery" : null;
    const pick2 = !llevar && domicilio && /^(1|domicilio|a domicilio|envio|enviar|entrega)/.test(low) ? "delivery" : pick;
    if (!pick2) {
      reply(tipo_pregunta(llevar, domicilio));
      return send_all();
    }
    s = await save(data, s, { tipo: pick2, paso: "nombre" });
    reply("¿A nombre de quién va el pedido?");
    return send_all();
  }
  if (s.paso === "nombre") {
    if (["cancelar", "salir"].includes(low)) {
      s = await save(data, s, { paso: "inicio" });
      reply("Pedido en pausa. " + HELP);
      return send_all();
    }
    const nombre = text.slice(0, 80);
    if (nombre.length < 2) {
      reply("Dime un nombre, por favor (mínimo 2 letras).");
      return send_all();
    }
    const cliente = { nombre, telefono };
    if (s.tipo === "delivery") {
      s = await save(data, s, { cliente, paso: "direccion" });
      reply("Escribe tu dirección separada por comas: *calle y número, colonia, referencias*. Ej.: «Hidalgo 123, Centro, portón verde».");
    } else {
      s = await save(data, s, { cliente, paso: "confirmar" });
      reply(summary(s));
    }
    return send_all();
  }
  if (s.paso === "direccion") {
    if (["cancelar", "salir"].includes(low)) {
      s = await save(data, s, { paso: "inicio" });
      reply("Pedido en pausa. " + HELP);
      return send_all();
    }
    const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length < 2) {
      reply("Necesito al menos *calle y número* y *colonia*, separados por coma. Ej.: «Hidalgo 123, Centro».");
      return send_all();
    }
    const direccion = { calle: parts[0]!.slice(0, 150), numero: "", colonia: parts[1]!.slice(0, 100), ciudad: "", cp: "", referencias: parts.slice(2).join(", ").slice(0, 300) };
    s = await save(data, s, { direccion, paso: "confirmar" });
    reply(summary(s));
    return send_all();
  }
  if (s.paso === "confirmar") {
    if (["si", "sí", "s", "ok", "confirmo", "confirmar", "enviar", "va", "dale"].includes(low)) {
      return finish(data, provider, msg, ctx, s, replies, send_all, save);
    }
    if (["no", "cancelar", "n"].includes(low)) {
      s = await save(data, s, { paso: "inicio" });
      reply("Pedido en pausa; tu carrito sigue guardado. " + HELP);
      return send_all();
    }
    reply("Responde *SÍ* para enviar tu pedido o *NO* para regresar.\n" + summary(s));
    return send_all();
  }

  // Comandos generales.
  if (["hola", "buenas", "buenos dias", "buenas tardes", "buenas noches", "inicio", "menu", "carta", "ver menu", "el menu"].includes(low)) {
    reply(`${greeting}\nEscribe lo que quieras pedir (ej. «2 tacos y 1 flan») o el número del platillo.`);
    for (const c of menu_text(menu)) reply(c);
    if (ctx.menu_url) reply(`También puedes verlo aquí: ${ctx.menu_url}`);
    return send_all();
  }
  if (["ayuda", "asesor", "humano", "persona", "mesero", "gerente"].includes(low)) {
    s = await save(data, s, { paso: "humano" });
    reply("Avisé al restaurante: una persona te contestará en cuanto pueda. Si quieres volver al asistente escribe *bot*.");
    return send_all();
  }
  if (["carrito", "pedido", "mi pedido", "ver pedido", "cuenta"].includes(low)) {
    reply(cart_text(s.carrito));
    return send_all();
  }
  if (["cancelar", "vaciar", "borrar todo", "limpiar", "reiniciar"].includes(low)) {
    await save(data, s, { carrito: [], paso: "inicio" });
    reply("Vacié tu carrito. Escribe *menú* cuando quieras empezar de nuevo.");
    return send_all();
  }
  if (["estado", "mi pedido?", "como va mi pedido", "donde esta mi pedido", "seguimiento"].includes(low)) {
    if (!s.ultimo_folio) reply("Todavía no tienes pedidos con nosotros por este medio.");
    else {
      try {
        const o = await find_by_folio(data, String(s.ultimo_folio));
        reply(estado_text(o));
      } catch {
        reply("No encontré tu último pedido; pide ayuda escribiendo *ayuda*.");
      }
    }
    return send_all();
  }
  const quitar = low.match(/^(quitar|quita|elimina|eliminar|borra|borrar|sin)\s+(.+)$/);
  if (quitar) {
    const target = find_items(s.carrito.map((l) => ({ id: l.producto_id, name: l.nombre, description: "", price_cents: l.precio_cents, category: "", image: null, disponible: true })), quitar[2]!);
    if (target.length !== 1) reply(target.length === 0 ? `No encontré «${quitar[2]}» en tu carrito.` : "Dime cuál: " + target.map((t) => t.name).join(", "));
    else {
      const left = s.carrito.filter((l) => l.producto_id !== target[0]!.id);
      s = await save(data, s, { carrito: left });
      reply(`Quité ${target[0]!.name}.\n${cart_text(left)}`);
    }
    return send_all();
  }
  if (["confirmar", "listo", "pedir", "ordenar", "terminar", "es todo", "eso es todo", "finalizar"].includes(low)) {
    if (s.carrito.length === 0) {
      reply(cart_text([]));
      return send_all();
    }
    const llevar = settings.para_llevar_activo === true;
    const domicilio = settings.domicilio_activo === true;
    if (!llevar && !domicilio) {
      reply("Por ahora no recibimos pedidos por WhatsApp. Pide en el restaurante, por favor.");
      return send_all();
    }
    s = await save(data, s, { paso: "tipo" });
    reply(`${cart_text(s.carrito)}\n\n${tipo_pregunta(llevar, domicilio)}`);
    return send_all();
  }

  // Pedido en texto libre.
  const parsed = parse_order_text(text, menu);
  if (parsed.adds.length > 0) {
    const cart = [...s.carrito];
    for (const a of parsed.adds) {
      const cur = cart.find((l) => l.producto_id === a.item.id);
      if (cur) cur.cantidad = Math.min(99, cur.cantidad + a.cantidad);
      else if (cart.length >= MAX_LINES) parsed.notes.push("Tu carrito ya tiene el máximo de platillos distintos.");
      else cart.push({ producto_id: a.item.id, nombre: a.item.name, cantidad: Math.min(99, a.cantidad), precio_cents: a.item.price_cents });
    }
    s = await save(data, s, { carrito: cart });
    reply(`${cart_text(cart)}${parsed.notes.length ? "\n" + parsed.notes.join("\n") : ""}\n\nEscribe más platillos o *confirmar* para terminar.`);
    return send_all();
  }
  if (parsed.notes.length > 0) {
    reply(parsed.notes.join("\n"));
    return send_all();
  }
  void sorted;
  reply("No te entendí. " + HELP);
  return send_all();
}

function tipo_pregunta(llevar: boolean, domicilio: boolean): string {
  if (llevar && domicilio) return "¿Cómo lo quieres? Responde *1* para llevar (pasas por él) o *2* a domicilio.";
  if (llevar) return "¿Lo quieres para llevar? Responde *1* y pasas por él.";
  return "Solo tenemos servicio a domicilio. Responde *1* para continuar.";
}

function summary(s: Session): string {
  const c = s.cliente as { nombre?: string } | null;
  const d = s.direccion as { calle?: string; colonia?: string; referencias?: string } | null;
  const lines = [cart_text(s.carrito), `Tipo: ${s.tipo === "delivery" ? "a domicilio" : "para llevar"}`, `A nombre de: ${c?.nombre ?? ""}`];
  if (s.tipo === "delivery" && d) lines.push(`Dirección: ${d.calle}, ${d.colonia}${d.referencias ? ` (${d.referencias})` : ""}`);
  lines.push("¿Lo enviamos? Responde *SÍ* o *NO*.");
  return lines.join("\n");
}

function estado_text(o: DomainRow): string {
  const folio = String(o.folio);
  if (o.revision === "pendiente") return `Tu pedido ${folio} fue recibido y está esperando confirmación del restaurante.`;
  if (o.revision === "rechazado") return `Tu pedido ${folio} no pudo aceptarse${o.motivo_rechazo ? `: ${o.motivo_rechazo}` : "."}`;
  const e: Record<string, string> = { recibido: "confirmado", en_preparacion: "en preparación", listo: "listo", en_camino: "en camino", entregado: "entregado" };
  return `Tu pedido ${folio} está ${e[String(o.estado_entrega)] ?? "confirmado"}.`;
}

async function finish(
  data: KirletDataClient,
  provider: MessagingProvider,
  msg: IncomingMessage,
  ctx: BotContext,
  s: Session,
  replies: string[],
  send_all: () => Promise<string[]>,
  save_fn: (data: KirletDataClient, s: Session, patch: Record<string, unknown>) => Promise<Session>,
): Promise<string[]> {
  try {
    const out = await create_public_order(data, {
      api_key_id: null,
      api_branch: ctx.branch_id,
      internal: true,
      // Un reenvío del mismo mensaje no duplica el pedido.
      idempotency_key: `wa:${provider.name}:${msg.provider_id}`.slice(0, 128),
      body: {
        tipo: String(s.tipo),
        canal: "whatsapp",
        items: s.carrito.map((l) => ({ producto_id: l.producto_id, cantidad: l.cantidad })),
        cliente: s.cliente as { nombre?: string; telefono?: string },
        direccion: (s.direccion as never) ?? undefined,
        notas: "Pedido por WhatsApp",
      },
    });
    const folio = String(out.body.folio);
    await save_fn(data, s, { carrito: [], paso: "inicio", ultimo_folio: folio, tipo: null, direccion: null });
    replies.push(`¡Listo! Recibimos tu pedido *${folio}* por ${money(Number(out.body.total_cents))}. ${String(out.body.mensaje ?? "")}\nTe avisaremos por aquí cuando cambie. Escribe *estado* para consultarlo.`);
  } catch (e) {
    const err = e as { code?: string; message?: string; error?: string };
    const m = err?.message ?? "intenta de nuevo en un momento";
    if (err?.code === "producto_no_disponible" || err?.error === "producto_no_disponible") {
      await save_fn(data, s, { paso: "inicio" });
      replies.push(`Algún platillo ya no está disponible (${m}). Escribe *carrito* para revisarlo.`);
    } else replies.push(`No pude enviar tu pedido: ${m}. Escribe *ayuda* para que te atienda una persona.`);
  }
  return send_all();
}
