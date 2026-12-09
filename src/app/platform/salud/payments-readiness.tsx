import type { PaymentsReadiness } from "@/server/payments/readiness";

/**
 * Preparación de cobros (MM-004): qué capacidades están listas y qué variables
 * faltan, solo por nombre. Nunca recibe ni muestra valores.
 */
export function PaymentsReadinessPanel({ readiness }: { readiness: PaymentsReadiness }) {
  return (
    <section aria-labelledby="cobros" className="space-y-3">
      <h2 id="cobros" className="text-base font-semibold">
        Preparación de cobros
      </h2>
      {readiness.platformTokenFallback === "open" ? (
        <p role="note" className="rounded-md border border-warning/50 bg-warning/10 p-3 text-sm">
          Falta <code>MERCADOPAGO_PLATFORM_STORE_IDS</code>: una tienda sin llaves propias de
          Mercado Pago cobraría en la cuenta de la plataforma (queda un aviso{" "}
          <code>payments.platform_token_fallback</code> en el registro). Defínela con los ids de las
          tiendas propias para que las demás tengan que conectar su cuenta.
        </p>
      ) : (
        <p className="text-sm text-fg-muted">
          Solo las tiendas de <code>MERCADOPAGO_PLATFORM_STORE_IDS</code> pueden cobrar con la
          cuenta de la plataforma; las demás necesitan su propia cuenta de Mercado Pago.
        </p>
      )}
      <ul className="grid gap-3 sm:grid-cols-2">
        {readiness.capabilities.map((c) => (
          <li key={c.key} className="rounded-md border border-border bg-surface p-4 text-sm">
            <p className="font-medium">
              {c.label}: {c.ok ? "lista" : "falta configurar"}
            </p>
            {c.missing.length > 0 ? (
              <ul className="mt-1 list-disc pl-5 text-fg-muted">
                {c.missing.map((name) => (
                  <li key={name}>
                    <code>{name}</code>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
