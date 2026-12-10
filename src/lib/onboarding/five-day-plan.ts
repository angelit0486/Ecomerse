import type { LaunchStep } from "./launch-steps";

// Plan de arranque de 5 días (MM-019 B1; ROADMAP_VALOR ítem 14): ordena los
// pasos de «Lanza tu tienda» por día. No agrega pasos ni cambia cuándo uno está
// listo: eso sigue siendo `launchSteps`.

export type PlanDay = 1 | 2 | 3 | 4 | 5;
export type PlanDayStatus = "listo" | "hoy" | "pendiente";

export const PLAN_DAYS: readonly { day: PlanDay; group: string; title: string }[] = [
  { day: 1, group: "marca", title: "Tu marca" },
  { day: 2, group: "catalogo", title: "Tu catálogo" },
  { day: 3, group: "cobrar", title: "Cobrar y entregar" },
  { day: 4, group: "reglas", title: "Reglas de la tienda" },
  { day: 5, group: "abrir", title: "Abrir la tienda" },
];

export interface FiveDayPlan {
  days: {
    day: PlanDay;
    title: string;
    steps: LaunchStep[];
    done: number;
    total: number;
    status: PlanDayStatus;
  }[];
  today: PlanDay | null;
}

function dayOf(group: string): PlanDay {
  return PLAN_DAYS.find((d) => d.group === group)?.day ?? 5;
}

export function fiveDayPlan(steps: readonly LaunchStep[]): FiveDayPlan {
  const grouped = PLAN_DAYS.map((d) => ({
    day: d.day,
    title: d.title,
    steps: steps.filter((s) => dayOf(s.group) === d.day),
  }));
  const pending = (s: LaunchStep) => !s.optional && !s.done;
  const today =
    grouped.find((d) => d.steps.some((s) => pending(s) && s.required))?.day ??
    grouped.find((d) => d.steps.some(pending))?.day ??
    null;
  return {
    today,
    days: grouped.map((d) => {
      const counted = d.steps.filter((s) => !s.optional);
      const status: PlanDayStatus =
        d.day === today
          ? "hoy"
          : (today === null || d.day < today) && !counted.some((s) => !s.done)
            ? "listo"
            : "pendiente";
      return {
        ...d,
        done: counted.filter((s) => s.done).length,
        total: counted.length,
        status,
      };
    }),
  };
}

export function todayLabel(plan: FiveDayPlan): string | null {
  if (plan.today === null) return null;
  const day = plan.days.find((d) => d.day === plan.today)!;
  return `Día ${day.day} · ${day.title}`;
}
