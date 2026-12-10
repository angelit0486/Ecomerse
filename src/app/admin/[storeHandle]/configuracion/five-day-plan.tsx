import type { FiveDayPlan, PlanDayStatus } from "@/lib/onboarding/five-day-plan";

// Plan de arranque de 5 días (MM-019 B2): mismos pasos que la lista de abajo,
// agrupados por día. El estado va en texto, no solo en color.
const STATUS_TEXT: Record<PlanDayStatus, string> = {
  listo: "✓ Listo",
  hoy: "Hoy toca",
  pendiente: "Pendiente",
};

export function FiveDayPlanView({ plan }: { plan: FiveDayPlan }) {
  return (
    <section aria-labelledby="plan-5-dias" className="space-y-2">
      <h2 id="plan-5-dias" className="text-base font-semibold">
        Plan de 5 días
      </h2>
      {plan.today === null ? (
        <p role="status" className="text-sm text-success">
          Tu plan está completo. Ya puedes publicar.
        </p>
      ) : null}
      <ol aria-label="Plan de 5 días" className="grid gap-2 sm:grid-cols-5">
        {plan.days.map((d) => (
          <li
            key={d.day}
            aria-current={d.status === "hoy" ? "step" : undefined}
            className="space-y-1.5 rounded-md border border-border p-3 text-sm aria-[current=step]:border-accent"
          >
            <p className="font-medium">
              Día {d.day} · {d.title}
            </p>
            <p className="flex items-baseline justify-between gap-2 text-[13px]">
              <span className="text-fg-muted">
                {d.done} de {d.total} listos
              </span>
              <span
                className={
                  d.status === "listo"
                    ? "font-medium text-success"
                    : d.status === "hoy"
                      ? "font-semibold text-fg"
                      : "text-fg-muted"
                }
              >
                {STATUS_TEXT[d.status]}
              </span>
            </p>
            {d.steps.length > 0 ? (
              <ul className="space-y-0.5 text-[13px]">
                {d.steps.map((s) => (
                  <li key={s.key}>
                    <a href={s.href} className="underline">
                      {s.title}
                    </a>
                    {s.done ? <span className="text-success"> · listo</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
