import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import {
  type IntegrationStatus,
  integrationLevels,
  integrationsStatusSchema,
  LEVEL_SYMBOL,
  LEVEL_WORD,
  MAX_PAYMENT_ACCOUNTS,
  STATUS_EMPTY,
  STATUS_ERROR,
} from "@/lib/integrations/status";
import { hasPermission } from "@/server/auth/context";
import { getStoreContextForPage } from "@/server/auth/store-context-page";
import { callRpc } from "@/server/db/rpc";
import { errorFields } from "@/server/observability/errors";
import { log } from "@/server/observability/logger";
import { createSupabaseServerClient } from "@/server/supabase/server";

export const metadata: Metadata = { title: "Estado de integraciones" };

const LEVEL_CLASS: Record<IntegrationStatus["level"], string> = {
  ok: "border-border",
  atencion: "border-fg",
  error: "border-fg",
  apagada: "border-border",
};

/**
 * Estado de integraciones (MM-017 B2): cuentas de pagos y API pública con
 * webhooks, en una sola página de solo lectura. Cada sección ve lo que su
 * permiso permite (`payments.manage`, `store.update` con `public_api`); la base
 * no devuelve secretos, URLs ni cargas. Sin acciones: el reintento manual sigue
 * en Integraciones.
 */
export default async function IntegrationsStatusPage({
  params,
}: {
  params: Promise<{ storeHandle: string }>;
}) {
  const { storeHandle } = await params;
  const ctx = await getStoreContextForPage(storeHandle);
  if (!hasPermission(ctx, "payments.manage") && !hasPermission(ctx, "store.update")) notFound();

  const base = `/admin/${ctx.store.handle}`;
  const format = new Intl.DateTimeFormat("es-MX", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: ctx.store.timezone || undefined,
  });
  const when = (iso: string) => format.format(new Date(iso));

  let items: IntegrationStatus[] | null = null;
  let accounts = 0;
  try {
    const supabase = await createSupabaseServerClient();
    const data = integrationsStatusSchema.parse(
      await callRpc(supabase, "integrations_status", { p_store_id: ctx.store.id }),
    );
    accounts = data.payments?.accounts.length ?? 0;
    items = integrationLevels(data, base, when);
  } catch (error) {
    log.warn("integrations.status_failed", errorFields(error));
    items = null;
  }

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">Estado de integraciones</h1>
        <p className="text-sm text-fg-muted">
          Cómo están tus cuentas de pagos y la API pública. Solo muestra lo que tu rol puede ver.
        </p>
      </header>

      {items === null ? (
        <p role="alert" className="rounded-md border border-fg p-4 text-sm">
          {STATUS_ERROR}. Vuelve a intentarlo en unos minutos.
        </p>
      ) : items.length === 0 ? (
        <p className="rounded-md border border-border p-6 text-sm">{STATUS_EMPTY}.</p>
      ) : (
        <ul className="space-y-3" aria-label="Integraciones">
          {items.map((it, i) => (
            <li
              key={`${it.href}-${i}`}
              className={`rounded-md border p-4 ${LEVEL_CLASS[it.level]}`}
              data-level={it.level}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-base font-semibold">{it.title}</h2>
                <span className="text-sm font-medium">
                  <span aria-hidden="true">{LEVEL_SYMBOL[it.level]} </span>
                  {LEVEL_WORD[it.level]}
                </span>
              </div>
              <p className="mt-1 text-sm">{it.detail}</p>
              <p className="mt-2 text-sm">
                <Link href={it.href} className="font-medium underline">
                  {it.href.endsWith("/ajustes/pagos") ? "Ir a Pagos" : "Ir a Integraciones"}
                </Link>
              </p>
            </li>
          ))}
        </ul>
      )}
      {accounts >= MAX_PAYMENT_ACCOUNTS && (
        <p className="text-[13px] text-fg-muted">
          Se muestran las primeras {MAX_PAYMENT_ACCOUNTS} cuentas de pagos.
        </p>
      )}
    </section>
  );
}
