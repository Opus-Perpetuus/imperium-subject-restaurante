/**
 * Codificador de tickets (plan §7): un mismo documento se emite en ESC/POS genérico,
 * Star en modo ESC/POS o Star Line Mode. Solo bytes y texto; el envío a la impresora lo
 * hace el puente nativo de escritorio (RAW red/usb/serial/bluetooth; Star = VID 0x0519).
 */

export const PERFILES_IMPRESORA = ["generico", "star_escpos", "star_line"] as const;
export type PerfilImpresora = (typeof PERFILES_IMPRESORA)[number];

export const STAR_USB_VENDOR_ID = 0x0519;

export const PERFILES_INFO: Record<PerfilImpresora, { label: string; comandos: string; usb_vendor_id: number | null }> = {
  generico: { label: "Térmica ESC/POS (Epson y compatibles)", comandos: "ESC/POS", usb_vendor_id: null },
  star_escpos: { label: "Star en modo ESC/POS", comandos: "ESC/POS (emulación Star)", usb_vendor_id: STAR_USB_VENDOR_ID },
  star_line: { label: "Star Line Mode (TSP143/TSP100 de fábrica)", comandos: "Star Line Mode", usb_vendor_id: STAR_USB_VENDOR_ID },
};

export function is_perfil(v: unknown): v is PerfilImpresora {
  return typeof v === "string" && (PERFILES_IMPRESORA as readonly string[]).includes(v);
}

type Align = "left" | "center" | "right";
type Op =
  | { k: "text"; s: string }
  | { k: "nl"; n: number }
  | { k: "align"; v: Align }
  | { k: "bold"; v: boolean }
  | { k: "size"; w: number; h: number }
  | { k: "qr"; data: string; size: number }
  | { k: "drawer" }
  | { k: "cut" };

// Página de códigos 858 (multilingüe): lo necesario para español.
const CP858: Record<string, number> = {
  "á": 0xa0, "é": 0x82, "í": 0xa1, "ó": 0xa2, "ú": 0xa3, "ñ": 0xa4, "Ñ": 0xa5, "¿": 0xa8, "¡": 0xad,
  "ü": 0x81, "Ü": 0x9a, "Á": 0xb5, "É": 0x90, "Í": 0xd6, "Ó": 0xe0, "Ú": 0xe9, "°": 0xf8, "€": 0xd5, "·": 0xfa, "ª": 0xa6, "º": 0xa7,
};

const FALLBACK: Record<string, string> = { "→": "->", "←": "<-", "–": "-", "—": "-", "“": '"', "”": '"', "‘": "'", "’": "'", "…": "...", "•": "*" };

export function encode_cp858(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const sub = FALLBACK[ch];
    if (sub) {
      for (const c of sub) out.push(c.charCodeAt(0));
      continue;
    }
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code < 0x7f) out.push(code);
    else if (CP858[ch] !== undefined) out.push(CP858[ch]!);
    else if (code === 10) out.push(10);
    else {
      const base = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      out.push(base.length === 1 && base.charCodeAt(0) < 0x7f && base.charCodeAt(0) >= 0x20 ? base.charCodeAt(0) : 0x3f);
    }
  }
  return out;
}

/** Ancho de columnas efectivo con el texto agrandado (cada carácter ocupa `w` columnas). */
const cols_for = (cols: number, w: number) => Math.max(1, Math.floor(cols / Math.max(1, w)));

export class Ticket {
  private ops: Op[] = [];
  private w = 1;
  constructor(
    public readonly columnas: number,
    public readonly perfil: PerfilImpresora = "generico",
  ) {}

  text(s: string): this {
    this.ops.push({ k: "text", s });
    return this;
  }
  nl(n = 1): this {
    this.ops.push({ k: "nl", n });
    return this;
  }
  line(s = ""): this {
    return this.text(s).nl();
  }
  align(v: Align): this {
    this.ops.push({ k: "align", v });
    return this;
  }
  bold(v = true): this {
    this.ops.push({ k: "bold", v });
    return this;
  }
  /** Tamaño 1–4 de ancho y alto. */
  size(w = 1, h = w): this {
    this.w = w;
    this.ops.push({ k: "size", w: Math.min(4, Math.max(1, w)), h: Math.min(4, Math.max(1, h)) });
    return this;
  }
  rule(ch = "-"): this {
    return this.line(ch.repeat(cols_for(this.columnas, this.w)));
  }
  /** «izq ........ der» a todo el ancho. */
  pair(left: string, right: string): this {
    const width = cols_for(this.columnas, this.w);
    const gap = width - left.length - right.length;
    if (gap >= 1) return this.line(left + " ".repeat(gap) + right);
    const room = Math.max(1, width - right.length - 1);
    return this.line(left.slice(0, room) + " " + right);
  }
  /** Texto que se parte en renglones sin cortar palabras (sangría opcional). */
  wrap(s: string, indent = 0): this {
    const width = cols_for(this.columnas, this.w) - indent;
    for (const para of s.split("\n")) {
      let cur = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        let w = word;
        while (w.length > width) {
          if (cur) {
            this.line(" ".repeat(indent) + cur);
            cur = "";
          }
          this.line(" ".repeat(indent) + w.slice(0, width));
          w = w.slice(width);
        }
        if (!cur) cur = w;
        else if (cur.length + 1 + w.length <= width) cur += " " + w;
        else {
          this.line(" ".repeat(indent) + cur);
          cur = w;
        }
      }
      this.line(" ".repeat(indent) + cur);
    }
    return this;
  }
  qr(data: string, size = 6): this {
    this.ops.push({ k: "qr", data, size });
    return this;
  }
  drawer(): this {
    this.ops.push({ k: "drawer" });
    return this;
  }
  cut(): this {
    this.ops.push({ k: "cut" });
    return this;
  }

  /** Texto plano (vista previa y pruebas). */
  to_text(): string {
    let out = "";
    for (const o of this.ops) {
      if (o.k === "text") out += o.s;
      else if (o.k === "nl") out += "\n".repeat(o.n);
    }
    return out.replace(/\n+$/, "");
  }

  to_bytes(): Uint8Array {
    const b: number[] = [];
    const star = this.perfil === "star_line";
    const push = (...x: number[]) => b.push(...x);
    push(0x1b, 0x40); // init (igual en ESC/POS y Star Line)
    if (star) push(0x1b, 0x1d, 0x74, 4); // ESC GS t 4 = CP858
    else push(0x1b, 0x74, 19); // ESC t 19 = CP858
    for (const o of this.ops) {
      switch (o.k) {
        case "text":
          b.push(...encode_cp858(o.s));
          break;
        case "nl":
          for (let i = 0; i < o.n; i++) push(0x0a);
          break;
        case "align": {
          const n = o.v === "left" ? 0 : o.v === "center" ? 1 : 2;
          if (star) push(0x1b, 0x1d, 0x61, n); // ESC GS a n
          else push(0x1b, 0x61, n); // ESC a n
          break;
        }
        case "bold":
          if (star) push(0x1b, o.v ? 0x45 : 0x46); // ESC E / ESC F
          else push(0x1b, 0x45, o.v ? 1 : 0);
          break;
        case "size":
          if (star) push(0x1b, 0x69, o.h - 1, o.w - 1); // ESC i n1(alto) n2(ancho)
          else push(0x1d, 0x21, ((o.w - 1) << 4) | (o.h - 1)); // GS ! n
          break;
        case "qr":
          if (star) {
            // ESC GS y S 0 n (modelo 2) · S 1 n (corrección M) · S 2 n (celda) · D 1 0 nL nH datos · P (imprimir)
            const d = [...new TextEncoder().encode(o.data)];
            push(0x1b, 0x1d, 0x79, 0x53, 0x30, 2, 0x1b, 0x1d, 0x79, 0x53, 0x31, 1, 0x1b, 0x1d, 0x79, 0x53, 0x32, Math.min(8, Math.max(1, o.size)));
            push(0x1b, 0x1d, 0x79, 0x44, 0x31, 0, d.length & 0xff, d.length >> 8, ...d, 0x1b, 0x1d, 0x79, 0x50);
          } else {
            const d = [...new TextEncoder().encode(o.data)];
            const len = d.length + 3;
            push(0x1d, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0); // modelo 2
            push(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x43, Math.min(16, Math.max(1, o.size))); // tamaño módulo
            push(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31); // corrección M
            push(0x1d, 0x28, 0x6b, len & 0xff, len >> 8, 0x31, 0x50, 0x30, ...d); // guardar
            push(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30); // imprimir
          }
          break;
        case "drawer":
          push(0x1b, 0x70, 0, 25, 250); // ESC p 0 t1 t2 (ambos modos)
          break;
        case "cut":
          push(0x0a, 0x0a, 0x0a);
          if (star) push(0x1b, 0x64, 3); // ESC d 3 = corte parcial con avance
          else push(0x1d, 0x56, 66, 3); // GS V 66 n = avance y corte parcial
          break;
      }
    }
    return Uint8Array.from(b);
  }

  to_base64(): string {
    return Buffer.from(this.to_bytes()).toString("base64");
  }
}
