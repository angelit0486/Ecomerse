// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PID = "11111111-1111-1111-1111-111111111111";

const mocks = vi.hoisted(() => ({
  product: null as unknown,
  permissions: new Set<string>(),
  calls: [] as unknown[][],
  warns: [] as unknown[][],
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/server/auth/store-context-page", () => ({
  getStoreContextForPage: async () => ({
    userId: "u1",
    store: { id: "s1", handle: "tienda", currency: "MXN", timezone: "America/Mexico_City" },
    orgRole: null,
    accessMode: "full",
    supportGrantId: null,
    permissions: mocks.permissions,
  }),
}));
vi.mock("@/server/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/server/catalog/queries", () => ({
  getProduct: async (...args: unknown[]) => {
    mocks.calls.push(args);
    if (mocks.product instanceof Error) throw mocks.product;
    return mocks.product;
  },
}));
vi.mock("@/server/observability/logger", () => ({
  log: { warn: (...a: unknown[]) => mocks.warns.push(a), info: () => {}, error: () => {} },
}));

import LabelsPage from "./page";

const variant = (over: Record<string, unknown> = {}) => ({
  id: "v1",
  options: { Tamaño: "500 g" },
  sku: "CAF-500",
  barcode: "4006381333931",
  price: 12950,
  compare_at_price: null,
  cost: null,
  status: "active",
  position: 0,
  net_content: null,
  servings_per_container: null,
  image_id: null,
  track_inventory: true,
  ...over,
});
const product = (variants: unknown[], over: Record<string, unknown> = {}) => ({
  id: PID,
  title: "Café de Chiapas",
  deleted_at: null,
  variants,
  ...over,
});

async function renderPage(sp: Record<string, string> = {}, productId = PID) {
  return render(
    await LabelsPage({
      params: Promise.resolve({ storeHandle: "tienda", productId }),
      searchParams: Promise.resolve(sp),
    }),
  );
}

beforeEach(() => {
  mocks.permissions = new Set(["products.read"]);
  mocks.calls = [];
  mocks.warns = [];
  mocks.product = product([
    variant(),
    variant({ id: "v2", options: { Tamaño: "1 kg" }, sku: "CAF-1K", barcode: null }),
  ]);
});
afterEach(cleanup);

describe("página de etiquetas", () => {
  it("404 sin products.read", async () => {
    mocks.permissions = new Set();
    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.calls).toHaveLength(0);
  });

  it("404 con un id que no es uuid", async () => {
    await expect(renderPage({}, "no-es-uuid")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("404 si el producto no es de la tienda o está borrado", async () => {
    mocks.product = null;
    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    mocks.product = product([variant()], { deleted_at: "2026-12-01T00:00:00Z" });
    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("lee el producto de la tienda del contexto y sin costos", async () => {
    await renderPage();
    expect(mocks.calls[0]!.slice(1)).toEqual(["s1", PID, false]);
  });

  it("dibuja una etiqueta por presentación con código y lista las que no tienen", async () => {
    await renderPage();
    const list = screen.getByRole("list", { name: "Etiquetas" });
    const labels = within(list).getAllByRole("listitem");
    expect(labels).toHaveLength(1);
    expect(
      within(labels[0]!).getByRole("img", { name: "Código de barras 4006381333931" }),
    ).toBeTruthy();
    expect(labels[0]!.textContent).toContain("500 g");
    expect(labels[0]!.textContent).toContain("SKU CAF-500");
    expect(labels[0]!.textContent).toContain("$129.50");
    expect(screen.getByText("1 presentación sin código de barras")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Imprimir" })).toBeTruthy();
    // Sin estilos en línea (CSP).
    expect(document.querySelector("[style]")).toBeNull();
  });

  it("copias repite las etiquetas y un valor fuera de rango vuelve a 1", async () => {
    await renderPage({ copias: "3", preset: "hoja-a4-3x8" });
    expect(
      within(screen.getByRole("list", { name: "Etiquetas" })).getAllByRole("listitem"),
    ).toHaveLength(3);
    cleanup();
    await renderPage({ copias: "99", preset: "nada" });
    expect(
      within(screen.getByRole("list", { name: "Etiquetas" })).getAllByRole("listitem"),
    ).toHaveLength(1);
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("rollo-50x25");
  });

  it("más de 240 etiquetas da el aviso y no imprime", async () => {
    mocks.product = product(
      Array.from({ length: 6 }, (_, i) => variant({ id: `v${i}`, barcode: `CODE-${i}` })),
    );
    await renderPage({ copias: "41" });
    expect(screen.getByRole("alert").textContent).toContain("Máximo 240 etiquetas por impresión");
    expect(screen.queryByRole("button", { name: "Imprimir" })).toBeNull();
  });

  it("el SVG va a tamaño real: ancho en mm, sin style ni preserveAspectRatio=none (MM-019 A.1)", async () => {
    await renderPage();
    const svg = screen.getByRole("img", { name: "Código de barras 4006381333931" });
    expect(svg.getAttribute("width")).toBe("38.61mm");
    expect(svg.getAttribute("height")).toBe("9mm");
    expect(svg.getAttribute("preserveAspectRatio")).toBeNull();
    expect(svg.getAttribute("style")).toBeNull();
  });

  it("un código demasiado largo para el rollo no genera etiqueta y se lista aparte", async () => {
    const long = "ABCDEFGHIJ-123456789";
    mocks.product = product([variant(), variant({ id: "v9", sku: "CAF-L", barcode: long })]);
    await renderPage();
    expect(screen.queryByRole("img", { name: `Código de barras ${long}` })).toBeNull();
    expect(
      screen.getByText(/1 presentación con código demasiado largo para este formato/),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Etiquetas" })).getAllByRole("listitem"),
    ).toHaveLength(1);
    cleanup();
    // En la hoja A4 sí cabe.
    await renderPage({ preset: "hoja-a4-3x8" });
    expect(screen.getByRole("img", { name: `Código de barras ${long}` })).toBeTruthy();
    expect(screen.queryByText(/demasiado largo/)).toBeNull();
  });

  it("si ningún código cabe, no hay hoja ni botón de imprimir", async () => {
    mocks.product = product([variant({ barcode: "A".repeat(32) })]);
    await renderPage();
    expect(screen.queryByRole("list", { name: "Etiquetas" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Imprimir" })).toBeNull();
    expect(screen.getByText(/Ningún código de este producto cabe/)).toBeTruthy();
  });

  it("sin códigos muestra cómo agregarlos", async () => {
    mocks.product = product([variant({ barcode: null })]);
    await renderPage();
    expect(screen.getByText(/Este producto no tiene códigos de barras/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Etiquetas" })).toBeNull();
  });

  it("un error de lectura muestra el aviso sin romper la página", async () => {
    mocks.product = Object.assign(new Error("boom secreto"), { code: "57014" });
    await renderPage();
    expect(screen.getByRole("alert").textContent).toContain("No se pudo leer el producto");
    expect(JSON.stringify(mocks.warns)).not.toContain("boom secreto");
  });
});
