/**
 * CSV (RFC 4180) para exportaciones (GATE0 §26.2). Comillas siempre que hagan
 * falta, saltos de línea CRLF y BOM UTF-8 para que Excel lea los acentos.
 *
 * Protección contra formula injection: una celda de TEXTO que empieza con
 * = + - @ tabulador o retorno se prefija con ' para que la hoja de cálculo no la
 * ejecute. Los números que genera la plataforma se escriben tal cual.
 */
export type CsvValue = string | number | boolean | CsvDecimal | null | undefined;

/**
 * Número decimal ya formateado por la plataforma (p. ej. pesos desde centavos):
 * se escribe tal cual, también negativo, sin la protección de texto (no es texto
 * del usuario). Solo acepta dígitos con signo y punto decimal.
 */
export interface CsvDecimal {
  readonly decimal: string;
}

const FORMULA_START = /^[=+\-@\t\r]/;
const DECIMAL = /^-?\d+(\.\d+)?$/;

/** Pesos (u otra moneda de 2 decimales) desde centavos enteros, sin flotantes. */
export function centsDecimal(cents: number | bigint): CsvDecimal {
  const value = BigInt(cents);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const units = abs / 100n;
  const rest = (abs % 100n).toString().padStart(2, "0");
  return { decimal: `${negative ? "-" : ""}${units}.${rest}` };
}

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  let text: string;
  if (typeof value === "number") {
    text = Number.isFinite(value) ? String(value) : "";
  } else if (typeof value === "boolean") {
    text = value ? "sí" : "no";
  } else if (typeof value === "object") {
    text = DECIMAL.test(value.decimal) ? value.decimal : "";
  } else {
    text = FORMULA_START.test(value) ? `'${value}` : value;
  }
  return /[",\r\n;]/.test(text) || text !== text.trim() ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(headers: readonly string[], rows: readonly (readonly CsvValue[])[]): string {
  const lines = [headers.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))];
  return `﻿${lines.join("\r\n")}\r\n`;
}
