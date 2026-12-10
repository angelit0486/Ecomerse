import { barcodeKind, labelFit, type BarcodeKind } from "./barcode";

// Hoja de etiquetas (MM-018 B2).

export const LABEL_PRESETS = {
  "rollo-50x25": { label: "50 × 25 mm, rollo", columns: 1 },
  "hoja-a4-3x8": { label: "Hoja A4, 3 × 8 de 70 × 37 mm", columns: 3 },
} as const;
/** Ancho útil para el código en cada formato (etiqueta menos márgenes), en mm. */
export const LABEL_USABLE_MM: Record<keyof typeof LABEL_PRESETS, number> = {
  "rollo-50x25": 47,
  "hoja-a4-3x8": 65,
} as const;
export type LabelPreset = keyof typeof LABEL_PRESETS;
export const DEFAULT_PRESET: LabelPreset = "rollo-50x25";

export const MIN_COPIES = 1;
export const MAX_COPIES = 50;
export const MAX_LABELS = 240;
export const MAX_LABELS_MESSAGE = "Máximo 240 etiquetas por impresión";

export function parsePreset(value: unknown): LabelPreset {
  return typeof value === "string" && Object.hasOwn(LABEL_PRESETS, value)
    ? (value as LabelPreset)
    : DEFAULT_PRESET;
}

/** Copias por presentación; cualquier valor fuera de 1–50 o no entero vuelve a 1. */
export function parseCopies(value: unknown): number {
  if (typeof value !== "string" || !/^\d{1,3}$/.test(value)) return MIN_COPIES;
  const n = Number(value);
  return n >= MIN_COPIES && n <= MAX_COPIES ? n : MIN_COPIES;
}

export type LabelItem = {
  variantId: string;
  barcode: string | null;
};

export type LabelFit = { moduleMm: number; widthMm: number; modules: number };
type Expanded<T> = T & { barcode: string; kind: BarcodeKind; fit: LabelFit | null };

export type ExpandResult<T extends LabelItem> =
  | { ok: true; labels: Expanded<T>[]; withoutCode: T[]; tooLong: T[] }
  | { ok: false; error: string; withoutCode: T[]; tooLong: T[] };

/**
 * Repite cada presentación con código `copies` veces. Con `usableMm`, un código
 * que no cabe legible en ese ancho no genera etiqueta y va a `tooLong` (MM-019 A.1).
 */
export function expandLabels<T extends LabelItem>(
  items: T[],
  copies: number,
  usableMm?: number,
): ExpandResult<T> {
  const valid: Expanded<T>[] = [];
  const withoutCode: T[] = [];
  const tooLong: T[] = [];
  for (const item of items) {
    const kind = item.barcode ? barcodeKind(item.barcode) : null;
    if (!kind || !item.barcode) {
      withoutCode.push(item);
      continue;
    }
    const fit = usableMm === undefined ? null : labelFit(kind, item.barcode, usableMm);
    if (usableMm !== undefined && !fit) tooLong.push(item);
    else valid.push({ ...item, barcode: item.barcode, kind, fit });
  }
  if (!Number.isInteger(copies) || copies < MIN_COPIES || copies > MAX_COPIES) {
    return { ok: false, error: `Copias de ${MIN_COPIES} a ${MAX_COPIES}`, withoutCode, tooLong };
  }
  if (valid.length * copies > MAX_LABELS) {
    return { ok: false, error: MAX_LABELS_MESSAGE, withoutCode, tooLong };
  }
  return {
    ok: true,
    labels: valid.flatMap((v) => Array.from({ length: copies }, () => v)),
    withoutCode,
    tooLong,
  };
}
