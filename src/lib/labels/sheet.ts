import { barcodeKind, type BarcodeKind } from "./barcode";

// Hoja de etiquetas (MM-018 B2).

export const LABEL_PRESETS = {
  "rollo-50x25": { label: "50 × 25 mm, rollo", columns: 1 },
  "hoja-a4-3x8": { label: "Hoja A4, 3 × 8 de 70 × 37 mm", columns: 3 },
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

export type ExpandResult<T extends LabelItem> =
  | { ok: true; labels: (T & { barcode: string; kind: BarcodeKind })[]; withoutCode: T[] }
  | { ok: false; error: string; withoutCode: T[] };

export function expandLabels<T extends LabelItem>(items: T[], copies: number): ExpandResult<T> {
  const valid: (T & { barcode: string; kind: BarcodeKind })[] = [];
  const withoutCode: T[] = [];
  for (const item of items) {
    const kind = item.barcode ? barcodeKind(item.barcode) : null;
    if (kind && item.barcode) valid.push({ ...item, barcode: item.barcode, kind });
    else withoutCode.push(item);
  }
  if (!Number.isInteger(copies) || copies < MIN_COPIES || copies > MAX_COPIES) {
    return { ok: false, error: `Copias de ${MIN_COPIES} a ${MAX_COPIES}`, withoutCode };
  }
  if (valid.length * copies > MAX_LABELS) {
    return { ok: false, error: MAX_LABELS_MESSAGE, withoutCode };
  }
  return {
    ok: true,
    labels: valid.flatMap((v) => Array.from({ length: copies }, () => v)),
    withoutCode,
  };
}
