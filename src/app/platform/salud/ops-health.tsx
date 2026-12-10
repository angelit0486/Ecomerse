import {
  agoText,
  heartbeatCodeNote,
  OPS_TASK_LABELS,
  opsCheckLabel,
  opsDetailText,
  type OpsCheck,
  type OpsSnapshot,
} from "@/lib/platform/ops";

const TONE: Record<OpsCheck["status"], { label: string; className: string }> = {
  ok: { label: "En orden", className: "border-success/40 bg-success/10" },
  degraded: { label: "Revisar", className: "border-warning/50 bg-warning/10" },
  fail: { label: "Falla", className: "border-danger/50 bg-danger/10" },
};

/**
 * Tarjeta «Operación» (MM-012 B4): chequeos de `ops_health`, latidos de las
 * tareas y conteos agregados. Solo conteos y códigos: nunca ids ni datos de
 * tiendas o compradores.
 */
export function OpsHealthPanel({ snapshot }: { snapshot: OpsSnapshot | "forbidden" | null }) {
  return (
    <section aria-labelledby="operacion" className="space-y-3">
      <h2 id="operacion" className="text-base font-semibold">
        Operación
      </h2>
      {snapshot === "forbidden" ? (
        <p className="text-sm text-fg-muted">
          El detalle de la operación lo ven dueño y administración de la plataforma.
        </p>
      ) : snapshot === null ? (
        <p role="alert" className="rounded-md border border-danger/50 bg-danger/10 p-3 text-sm">
          No se pudo leer el estado de la operación. Vuelve a cargar la página; si sigue igual,
          revisa que la base esté al día con las migraciones.
        </p>
      ) : (
        <OpsBody snapshot={snapshot} />
      )}
    </section>
  );
}

function OpsBody({ snapshot }: { snapshot: OpsSnapshot }) {
  const failing = snapshot.checks.filter((c) => c.status !== "ok");
  const counts: [string, number][] = [
    ["Trabajos en cola", snapshot.jobs.by_status.pending],
    ["Trabajos reintentando", snapshot.jobs.by_status.failed],
    ["Trabajos muertos en 24 h", snapshot.jobs.by_status.dead_24h],
    ["Entregas pendientes", snapshot.webhook_deliveries.pending],
    ["Entregas fallidas", snapshot.webhook_deliveries.failed],
    ["Avisos de pago sin procesar", snapshot.payment_events.unprocessed],
    ["Avisos de pago con error", snapshot.payment_events.processing_failed],
    ["Pagos pendientes de más de 30 min", snapshot.payments.pending_over_30m],
    [
      "Pagos sin comisión real, tiendas con la función encendida (30 días)",
      snapshot.payments.payments_without_real_fee,
    ],
    [
      "Pagos sin comisión real, todas las tiendas (30 días)",
      snapshot.payments.succeeded_payments_30d_without_real_fee,
    ],
  ];
  return (
    <div className="space-y-4">
      {snapshot.checks.length === 0 ? (
        <p className="text-sm text-fg-muted">Todavía no hay chequeos que mostrar.</p>
      ) : (
        <>
          <p className="text-sm">
            {failing.length === 0
              ? "Todos los chequeos están en orden."
              : `${failing.length} de ${snapshot.checks.length} chequeos necesitan revisión.`}
          </p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {snapshot.checks.map((c) => (
              <li
                key={c.check}
                data-check={c.check}
                data-status={c.status}
                className={`rounded-md border p-3 text-sm ${TONE[c.status].className}`}
              >
                <p className="font-medium">
                  {opsCheckLabel(c.check)}: {TONE[c.status].label}
                </p>
                <p className="text-fg-muted">{opsDetailText(c.detail_code)}</p>
              </li>
            ))}
          </ul>
        </>
      )}

      <section className="rounded-md border border-border bg-surface p-4">
        <h3 className="mb-2 text-sm font-semibold">Tareas (latidos)</h3>
        {snapshot.heartbeats.length === 0 ? (
          <p className="text-sm text-fg-muted">
            Ninguna tarea ha dejado latido todavía. Aparecen después de la primera corrida del
            ejecutor de trabajos.
          </p>
        ) : (
          <dl className="space-y-1 text-sm">
            {snapshot.heartbeats.map((h) => (
              <div key={h.task} className="flex flex-wrap justify-between gap-x-3">
                <dt className="text-fg-muted">{OPS_TASK_LABELS[h.task] ?? h.task}</dt>
                <dd className="tabular-nums">
                  Corrió {agoText(h.last_run_seconds)} · último éxito {agoText(h.last_ok_seconds)}
                  {h.failures > 0 ? ` · ${h.failures} de ${h.runs} con error` : ""}
                  {heartbeatCodeNote(h) ? ` (${heartbeatCodeNote(h)})` : ""}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section className="rounded-md border border-border bg-surface p-4">
        <h3 className="mb-2 text-sm font-semibold">Conteos de toda la plataforma</h3>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          {counts.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3">
              <dt className="text-fg-muted">{label}</dt>
              <dd className="font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
