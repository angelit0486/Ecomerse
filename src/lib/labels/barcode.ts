// Códigos de barras sin dependencias (MM-018 B1). Devuelven módulos 0/1
// (1 = barra negra) para dibujar `<rect>` en un SVG.

export type BarcodeKind = "ean13" | "code128";

const CODE128_RE = /^[0-9A-Za-z-]{4,32}$/;

export function ean13CheckDigit(first12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

export function barcodeKind(value: string): BarcodeKind | null {
  if (/^\d{13}$/.test(value) && ean13CheckDigit(value.slice(0, 12)) === Number(value[12])) {
    return "ean13";
  }
  return CODE128_RE.test(value) ? "code128" : null;
}

const EAN_L = [
  "0001101",
  "0011001",
  "0010011",
  "0111101",
  "0100011",
  "0110001",
  "0101111",
  "0111011",
  "0110111",
  "0001011",
];
const EAN_G = [
  "0100111",
  "0110011",
  "0011011",
  "0100001",
  "0011101",
  "0111001",
  "0000101",
  "0010001",
  "0001001",
  "0010111",
];
const EAN_R = EAN_L.map((p) => [...p].map((c) => (c === "0" ? "1" : "0")).join(""));
const EAN_PARITY = [
  "LLLLLL",
  "LLGLGG",
  "LLGGLG",
  "LLGGGL",
  "LGLLGG",
  "LGGLLG",
  "LGGGLL",
  "LGLGLG",
  "LGLGGL",
  "LGGLGL",
];

function bits(s: string): number[] {
  return [...s].map((c) => (c === "1" ? 1 : 0));
}

/** 95 módulos: guarda 101, 6 dígitos L/G, guarda 01010, 6 dígitos R, guarda 101. */
export function ean13Bars(value: string): number[] {
  if (barcodeKind(value) !== "ean13") throw new Error("EAN-13 inválido");
  const d = [...value].map(Number);
  const parity = EAN_PARITY[d[0]!]!;
  let out = "101";
  for (let i = 1; i <= 6; i++) out += (parity[i - 1] === "L" ? EAN_L : EAN_G)[d[i]!]!;
  out += "01010";
  for (let i = 7; i <= 12; i++) out += EAN_R[d[i]!]!;
  out += "101";
  return bits(out);
}

// Anchos (barra, espacio, …) de los 107 símbolos de Code 128; 103–105 son los
// inicios A/B/C y 106 la parada (7 elementos, 13 módulos).
export const CODE128_PATTERNS = [
  "212222",
  "222122",
  "222221",
  "121223",
  "121322",
  "131222",
  "122213",
  "122312",
  "132212",
  "221213",
  "221312",
  "231212",
  "112232",
  "122132",
  "122231",
  "113222",
  "123122",
  "123221",
  "223211",
  "221132",
  "221231",
  "213212",
  "223112",
  "312131",
  "311222",
  "321122",
  "321221",
  "312212",
  "322112",
  "322211",
  "212123",
  "212321",
  "232121",
  "111323",
  "131123",
  "131321",
  "112313",
  "132113",
  "132311",
  "211313",
  "231113",
  "231311",
  "112133",
  "112331",
  "132131",
  "113123",
  "113321",
  "133121",
  "313121",
  "211331",
  "231131",
  "213113",
  "213311",
  "213131",
  "311123",
  "311321",
  "331121",
  "312113",
  "312311",
  "332111",
  "314111",
  "221411",
  "431111",
  "111224",
  "111422",
  "121124",
  "121421",
  "141122",
  "141221",
  "112214",
  "112412",
  "122114",
  "122411",
  "142112",
  "142211",
  "241211",
  "221114",
  "413111",
  "241112",
  "134111",
  "111242",
  "121142",
  "121241",
  "114212",
  "124112",
  "124211",
  "411212",
  "421112",
  "421211",
  "212141",
  "214121",
  "412121",
  "111143",
  "111341",
  "131141",
  "114113",
  "114311",
  "411113",
  "411311",
  "113141",
  "114131",
  "311141",
  "411131",
  "211412",
  "211214",
  "211232",
  "2331112",
] as const;
export const CODE128_START_B = 104;
export const CODE128_STOP = 106;

/** Símbolos de Code 128 B: inicio, datos, verificador y parada. */
export function code128Symbols(value: string): number[] {
  if (!CODE128_RE.test(value)) throw new Error("Valor no válido para Code 128");
  const data = [...value].map((c) => c.charCodeAt(0) - 32);
  const check = data.reduce((sum, v, i) => sum + (i + 1) * v, CODE128_START_B) % 103;
  return [CODE128_START_B, ...data, check, CODE128_STOP];
}

export function code128Bars(value: string): number[] {
  const out: number[] = [];
  for (const symbol of code128Symbols(value)) {
    const pattern = CODE128_PATTERNS[symbol]!;
    [...pattern].forEach((w, i) => {
      for (let k = 0; k < Number(w); k++) out.push(i % 2 === 0 ? 1 : 0);
    });
  }
  return out;
}

export function barcodeBars(value: string): number[] | null {
  const kind = barcodeKind(value);
  if (kind === "ean13") return ean13Bars(value);
  if (kind === "code128") return code128Bars(value);
  return null;
}

/** Une módulos negros contiguos en rectángulos `{ x, width }`. */
export function barcodeRects(bars: number[], moduleWidth: number): { x: number; width: number }[] {
  const rects: { x: number; width: number }[] = [];
  let i = 0;
  while (i < bars.length) {
    if (bars[i] !== 1) {
      i++;
      continue;
    }
    const start = i;
    while (i < bars.length && bars[i] === 1) i++;
    rects.push({ x: start * moduleWidth, width: (i - start) * moduleWidth });
  }
  return rects;
}

// Ancho de módulo (barra más fina) fijo en mm (MM-019 A.1): el SVG se dibuja a
// tamaño real en lugar de estirarse a lo ancho de la etiqueta.
export const QUIET_MODULES: Record<BarcodeKind, number> = { ean13: 11, code128: 10 };
export const PREFERRED_MODULE_MM: Record<BarcodeKind, number> = { ean13: 0.33, code128: 0.25 };
/** Por debajo de esto los lectores comunes ya no leen el código. */
export const MIN_MODULE_MM = 0.19;

/** Módulo y ancho total (con zona libre) para que el código quepa en `usableMm`, o `null` si no cabe legible. */
export function labelFit(
  kind: BarcodeKind,
  value: string,
  usableMm: number,
): { moduleMm: number; widthMm: number; modules: number } | null {
  const bars = kind === "ean13" ? ean13Bars(value) : code128Bars(value);
  const modules = bars.length + QUIET_MODULES[kind] * 2;
  const moduleMm = Math.min(PREFERRED_MODULE_MM[kind], usableMm / modules);
  if (moduleMm < MIN_MODULE_MM) return null;
  return { moduleMm, widthMm: Math.round(moduleMm * modules * 100) / 100, modules };
}
