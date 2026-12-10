// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { fiveDayPlan } from "@/lib/onboarding/five-day-plan";
import type { LaunchStep } from "@/lib/onboarding/launch-steps";

import { FiveDayPlanView } from "./five-day-plan";

const step = (
  key: string,
  group: LaunchStep["group"],
  over: Partial<LaunchStep> = {},
): LaunchStep => ({
  key,
  group,
  title: `Paso ${key}`,
  detail: "",
  why: "",
  href: `#paso-${key}`,
  done: false,
  required: true,
  ...over,
});

afterEach(cleanup);

describe("FiveDayPlanView", () => {
  it("muestra los 5 días con estado en texto y el de hoy marcado", () => {
    const plan = fiveDayPlan([
      step("contact", "marca", { done: true }),
      step("products", "catalogo"),
      step("payments", "cobrar"),
      step("policies", "reglas"),
      step("publish", "abrir"),
    ]);
    render(<FiveDayPlanView plan={plan} />);
    const list = screen.getByRole("list", { name: "Plan de 5 días" });
    expect(list.querySelectorAll(":scope > li")).toHaveLength(5);
    const first = screen.getByText("Día 1 · Tu marca").closest("li")!;
    expect(first.textContent).toContain("1 de 1 listos");
    expect(first.textContent).toContain("Listo");
    const today = document.querySelector('[aria-current="step"]')!;
    expect(today.textContent).toContain("Día 2 · Tu catálogo");
    expect(today.textContent).toContain("Hoy toca");
    expect(screen.getByText("Día 3 · Cobrar y entregar").closest("li")!.textContent).toContain(
      "Pendiente",
    );
    expect(screen.getByRole("link", { name: "Paso products" }).getAttribute("href")).toBe(
      "#paso-products",
    );
    expect(screen.queryByText(/Tu plan está completo/)).toBeNull();
  });

  it("todo listo: lo dice sin día de hoy", () => {
    render(<FiveDayPlanView plan={fiveDayPlan([step("contact", "marca", { done: true })])} />);
    expect(screen.getByRole("status").textContent).toBe(
      "Tu plan está completo. Ya puedes publicar.",
    );
    expect(document.querySelector('[aria-current="step"]')).toBeNull();
  });
});
