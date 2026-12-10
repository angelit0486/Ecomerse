import { describe, expect, it } from "vitest";

import { fiveDayPlan, todayLabel } from "./five-day-plan";
import type { LaunchStep } from "./launch-steps";

const step = (key: string, group: string, over: Partial<LaunchStep> = {}): LaunchStep => ({
  key,
  group: group as LaunchStep["group"],
  title: key,
  detail: "",
  why: "",
  href: `#paso-${key}`,
  done: false,
  required: true,
  ...over,
});

const all = (over: Record<string, Partial<LaunchStep>> = {}) =>
  [
    step("contact", "marca"),
    step("logo", "marca", { required: false }),
    step("products", "catalogo"),
    step("payments", "cobrar"),
    step("tax", "cobrar", { required: false }),
    step("policies", "reglas"),
    step("publish", "abrir"),
    step("domain", "abrir", { required: false, optional: true }),
  ].map((s) => ({ ...s, ...over[s.key] }));

describe("fiveDayPlan", () => {
  it("todo pendiente: hoy toca el día 1", () => {
    const plan = fiveDayPlan(all());
    expect(plan.today).toBe(1);
    expect(plan.days.map((d) => d.status)).toEqual([
      "hoy",
      "pendiente",
      "pendiente",
      "pendiente",
      "pendiente",
    ]);
    expect(todayLabel(plan)).toBe("Día 1 · Tu marca");
  });

  it("día 1 listo: hoy toca el día 2 y el 1 queda listo", () => {
    const plan = fiveDayPlan(all({ contact: { done: true }, logo: { done: true } }));
    expect(plan.today).toBe(2);
    expect(plan.days[0]).toMatchObject({ status: "listo", done: 2, total: 2 });
    expect(plan.days[1]!.status).toBe("hoy");
  });

  it("un día con solo recomendados pendientes va después de uno con un necesario pendiente", () => {
    // Día 1: solo falta el logo (recomendado). Día 3: faltan los pagos (necesario).
    const plan = fiveDayPlan(
      all({
        contact: { done: true },
        products: { done: true },
        policies: { done: true },
        publish: { done: true },
      }),
    );
    expect(plan.today).toBe(3);
    expect(plan.days[0]!.status).toBe("pendiente");
    expect(plan.days[1]!.status).toBe("listo");
  });

  it("sin necesarios pendientes, hoy es el primer día con algo pendiente", () => {
    const plan = fiveDayPlan(
      all({
        contact: { done: true },
        products: { done: true },
        payments: { done: true },
        policies: { done: true },
        publish: { done: true },
      }),
    );
    expect(plan.today).toBe(1);
  });

  it("todo listo: sin día de hoy y todos listos", () => {
    const keys = ["contact", "logo", "products", "payments", "tax", "policies", "publish"];
    const plan = fiveDayPlan(all(Object.fromEntries(keys.map((k) => [k, { done: true }]))));
    expect(plan.today).toBeNull();
    expect(plan.days.every((d) => d.status === "listo")).toBe(true);
    expect(todayLabel(plan)).toBeNull();
  });

  it("los pasos opcionales no cuentan", () => {
    const plan = fiveDayPlan(all());
    expect(plan.days[4]).toMatchObject({ total: 1, done: 0 });
    expect(plan.days[4]!.steps.map((s) => s.key)).toEqual(["publish", "domain"]);
  });

  it("un grupo desconocido cae en el día 5", () => {
    const plan = fiveDayPlan([step("raro", "otro")]);
    expect(plan.days[4]!.steps.map((s) => s.key)).toEqual(["raro"]);
    expect(plan.today).toBe(5);
  });
});
