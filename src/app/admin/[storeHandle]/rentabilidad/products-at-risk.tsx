import Link from "next/link";

import {
  lowMarginLabel,
  marginBpsLabel,
  type ProductsAtRisk,
  withoutCostLabel,
} from "@/lib/profit/dashboard";

/**
 * «Productos con pérdida o margen bajo» (MM-015 B2). Lo calcula
 * `public.profit_products_at_risk` con la misma cuenta que el reporte; los
 * productos sin costo no se adivinan: se cuentan aparte con su enlace.
 */
export function ProductsAtRiskSection({
  data,
  money,
  productHref,
}: {
  data: ProductsAtRisk | "error";
  money: (cents: number) => string;
  /** null: sin permiso para abrir la ficha; el nombre va sin enlace. */
  productHref: ((productId: string) => string) | null;
}) {
  const name = (id: string, title: string) =>
    productHref ? (
      <Link href={productHref(id)} className="underline">
        {title}
      </Link>
    ) : (
      title
    );
  return (
    <section aria-labelledby="en-riesgo" className="space-y-2">
      <h2 id="en-riesgo" className="font-semibold">
        Productos con pérdida o margen bajo
      </h2>
      {data === "error" ? (
        <p role="status" className="text-sm text-fg-muted">
          No pudimos revisar qué productos pierden dinero. Recarga la página para intentarlo de
          nuevo.
        </p>
      ) : (
        <>
          <p className="text-[13px] text-fg-muted">
            Utilidad negativa o {lowMarginLabel(data.low_margin_bps).toLowerCase()}, antes de
            comisiones y envío. Los que más pierden, primero.
          </p>
          {data.products.length === 0 ? (
            <p className="rounded-md border border-border p-4 text-sm text-fg-muted">
              Ningún producto con costo capturado se vendió con pérdida ni con margen bajo en este
              periodo.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-[13px] text-fg-muted">
                    <th scope="col" className="py-2 pr-4 font-normal">
                      Producto
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Unidades
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Ingresos
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Costo
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Utilidad
                    </th>
                    <th scope="col" className="py-2 text-right font-normal">
                      Margen
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.products.map((p) => (
                    <tr key={p.product_id} className="border-b border-border">
                      <th scope="row" className="py-2 pr-4 text-left font-normal">
                        {name(p.product_id, p.title)}
                      </th>
                      <td className="py-2 pr-4 text-right tabular-nums">{p.units}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{money(p.revenue)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{money(p.cost)}</td>
                      <td
                        className={`py-2 pr-4 text-right tabular-nums ${p.profit < 0 ? "text-danger" : ""}`}
                      >
                        {money(p.profit)}
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {marginBpsLabel(p.margin_bps)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.products_at_risk > data.products.length ? (
            <p className="text-[13px] text-fg-muted">
              Se muestran {data.products.length} de {data.products_at_risk}.
            </p>
          ) : null}
          {data.products_without_cost > 0 ? (
            <div className="rounded-md border border-warning p-3 text-sm">
              <p className="font-medium">{withoutCostLabel(data.products_without_cost)}</p>
              <p className="text-[13px] text-fg-muted">
                Sin su costo no sabemos si pierden dinero. Captúralo en su ficha:
              </p>
              <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {data.without_cost.map((p) => (
                  <li key={p.product_id}>{name(p.product_id, p.title)}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
