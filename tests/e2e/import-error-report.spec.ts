import { expect, test, type Page } from "@playwright/test";

import { readFile } from "node:fs/promises";

import {
  admin,
  createAuthUser,
  createTenant,
  expectNoSeriousA11yViolations,
  loginNewStaff,
  runJobs,
  uniq,
} from "./support";

/**
 * RM-12 (2026-11-28, docs/audit/RM-12-revisor-archivo.md): todos los errores de
 * un archivo en un solo reporte.
 * C1: el CSV de errores de una importación no se corta en las 1,000 filas que
 *     PostgREST entrega por consulta (max_rows).
 * C2–C5: un archivo de 10,000 filas (4 partes) tiene UN solo CSV con los errores de
 *     todas las partes, marca el SKU repetido entre partes antes de aplicar, tarda
 *     menos de 30 s y otra tienda no lo puede leer.
 */
test.describe.configure({ mode: "serial" });

const run = uniq();
const ownerEmail = `reporte-${run}@example.test`;
let tenant: Awaited<ReturnType<typeof createTenant>>;

const HEADER = "handle,title,status,sku,price,inventory_quantity";
const otherEmail = `reporte-otra-${run}@example.test`;
let otherTenant: Awaited<ReturnType<typeof createTenant>>;

/**
 * Hoja simple de ropa: `products` playeras en 2 tallas (10,000 filas con 5,000).
 * Cada 50 playeras, precio «abc» en sus dos tallas. La talla CH de la playera 4001
 * (parte 4) usa el SKU de la playera 10 (parte 1).
 */
function ropa(products: number) {
  const lines = ["Producto,Talla,Precio,Existencias,SKU,Publicado"];
  for (let i = 1; i <= products; i += 1) {
    for (const size of ["CH", "M"]) {
      const sku = i === 4001 && size === "CH" ? "PL-10-CH" : `PL-${i}-${size}`;
      lines.push(`Playera ${i},${size},${i % 50 === 0 ? "abc" : "249.00"},3,${sku},no`);
    }
  }
  return Buffer.from(`${lines.join("\r\n")}\r\n`);
}

/** `rows` productos; los que cumplen `bad(i)` llevan un precio que no es importe. */
function sheet(rows: number, bad: (i: number) => boolean) {
  const lines = [HEADER];
  for (let i = 1; i <= rows; i += 1) {
    lines.push(`rep-${i},Producto ${i},draft,REP-${i},${bad(i) ? "abc" : "120.00"},${i % 7}`);
  }
  return Buffer.from(`${lines.join("\n")}\n`);
}

/** Corre la cola (como el cron) hasta que la página muestre `text`. */
async function untilVisible(page: Page, text: RegExp | string, timeout = 240_000) {
  await expect(async () => {
    await runJobs();
    await page.reload();
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout, intervals: [1_000, 2_000, 3_000] });
}

/** Filas de datos de un CSV (sin el encabezado ni la línea final vacía). */
const dataLines = (csv: string) =>
  csv
    .replace(/^\uFEFF/, "")
    .trimEnd()
    .split(/\r?\n/)
    .slice(1);

test.beforeAll(async () => {
  tenant = await createTenant(`rp${run}`, await createAuthUser(ownerEmail));
  const [plan] = await admin<{ id: string }[]>`
    insert into public.plans (key, name) values ('e2e_reporte', 'e2e_reporte')
    on conflict (key) do update set name = excluded.name returning id`;
  await admin`insert into public.plan_entitlements (plan_id, key, value_int)
              values (${plan!.id}, 'max_stores', 5), (${plan!.id}, 'max_staff', 20),
                     (${plan!.id}, 'max_products', 20000), (${plan!.id}, 'storage_mb', 1000)
              on conflict (plan_id, key) do update set value_int = excluded.value_int`;
  await admin`update public.subscriptions set plan_id = ${plan!.id} where organization_id = ${tenant.orgId}`;
  otherTenant = await createTenant(`ro${run}`, await createAuthUser(otherEmail));
});

test("C1: el CSV de errores trae las 1,500 filas con error, no solo 1,000", async ({ page }) => {
  test.setTimeout(600_000);
  await loginNewStaff(page, ownerEmail);
  await page.goto(`/admin/${tenant.handle}/productos/importar`);
  // 2,000 filas, 1,500 con error (las que no son múltiplo de 4).
  await page.getByLabel(/^Archivo CSV de esta plataforma/).setInputFiles({
    name: "muchos-errores.csv",
    mimeType: "text/csv",
    buffer: sheet(2000, (i) => i % 4 !== 0),
  });
  await page.getByRole("button", { name: "Validar archivo" }).click();
  await expect(page.getByRole("heading", { name: "muchos-errores.csv" })).toBeVisible({
    timeout: 120_000,
  });
  await untilVisible(page, "Descargar las filas con error (CSV)");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Descargar las filas con error (CSV)" }).click(),
  ]);
  const csv = await readFile((await download.path())!, "utf8");
  const lines = dataLines(csv);
  expect(csv).toContain("fila,errores,handle");
  expect(lines).toHaveLength(1500);
  // En orden de fila: la primera es la fila 2 (rep-1) y la última la 2000 (rep-1999).
  expect(lines[0]).toMatch(/^2,/);
  expect(lines.at(-1)).toMatch(/^2000,.*rep-1999/);
  await expectNoSeriousA11yViolations(page);
});

test("C2–C5: 10,000 filas en 4 partes, un solo CSV con todos los errores y el SKU repetido", async ({
  page,
  browser,
}) => {
  test.setTimeout(900_000);
  await loginNewStaff(page, ownerEmail);
  await page.goto(`/admin/${tenant.handle}/productos/importar`);
  await page.getByLabel(/^Archivo CSV de esta plataforma/).setInputFiles({
    name: "ropa-10k.csv",
    mimeType: "text/csv",
    buffer: ropa(5000),
  });
  await page.getByRole("button", { name: "Validar archivo" }).click();
  await expect(page.getByRole("heading", { name: "ropa-10k.csv" })).toBeVisible({
    timeout: 180_000,
  });
  await expect(page.getByText("10,000 filas en 4 partes")).toBeVisible();

  // Antes de aplicar: el total de filas con error y el SKU repetido entre partes.
  await untilVisible(page, "Errores del archivo");
  const report = page.getByRole("region", { name: "Errores del archivo" });
  await expect(report).toContainText("200 filas con error en las partes 1, 2, 3 y 4.");
  await expect(report.getByRole("alert")).toContainText(
    "1 SKU repetido entre partes (por ejemplo, PL-10-CH en las filas 20 y 8002)",
  );
  await expect(report.getByRole("alert")).toContainText("se detendría en la parte 4");
  await expectNoSeriousA11yViolations(page);

  // Un solo CSV: 200 filas con error + la del SKU repetido, en orden de fila.
  const link = report.getByRole("link", { name: "Descargar todos los errores del archivo (CSV)" });
  const href = (await link.getAttribute("href"))!;
  const started = Date.now();
  const response = await page.request.get(href);
  const elapsed = Date.now() - started;
  console.log(`RM-12 reporte del lote de 10,000 filas: ${elapsed} ms`);
  test.info().annotations.push({ type: "RM-12 ms reporte 10k", description: String(elapsed) });
  expect(response.status()).toBe(200);
  expect(elapsed).toBeLessThan(30_000);
  const csv = await response.text();
  const lines = dataLines(csv);
  expect(csv.replace(/^\uFEFF/, "").split(/\r?\n/)[0]).toMatch(/^fila,parte,errores,/);
  expect(lines).toHaveLength(201);
  const rows = lines.map((l) => Number(l.split(",")[0]));
  expect(rows).toEqual([...rows].sort((a, b) => a - b));
  expect(new Set(lines.map((l) => l.split(",")[1]))).toEqual(new Set(["1", "2", "3", "4"]));
  expect(lines.find((l) => l.startsWith("8002,"))).toContain(
    "sku: repetido en otra parte (también en la fila 20, parte 1); al aplicar, la parte 4 se detendría",
  );
  expect(lines.filter((l) => l.includes("price: escribe un importe como 199.50"))).toHaveLength(
    200,
  );
  // El enlace de la descarga también funciona como enlace normal.
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe("ropa-10k-errores.csv");

  // C5: otra tienda no lo lee, ni con su propia dirección ni con la de esta tienda.
  const other = await browser.newPage();
  await loginNewStaff(other, otherEmail);
  const batchPath = href.replace(`/admin/${tenant.handle}/`, `/admin/${otherTenant.handle}/`);
  expect((await other.request.get(batchPath)).status()).toBe(404);
  expect((await other.request.get(href)).status()).toBe(404);
  await other.close();
});
