import { describe, expect, it } from "vitest";

import {
  PLAN_LOST_MESSAGE,
  PLAN_REQUIRED_MESSAGE,
  planState,
  STORE_FEATURES,
  visibleFeatures,
} from "./store-features";

describe("Ajustes → Funciones", () => {
  it("muestra solo las que la base permite y tienen texto, en orden fijo", () => {
    const rows = [
      { key: "mobile_input_size", enabled: true, locked: false },
      { key: "hero_image_carousel", enabled: false, locked: false },
      { key: "clave_sin_texto", enabled: true, locked: false },
    ];
    expect(visibleFeatures(rows).map((f) => [f.key, f.enabled])).toEqual([
      ["hero_image_carousel", false],
      ["mobile_input_size", true],
    ]);
  });

  it("cada función explica qué hace y dónde se nota", () => {
    for (const copy of Object.values(STORE_FEATURES)) {
      expect(copy.title.length).toBeGreaterThan(3);
      expect(copy.description.length).toBeGreaterThan(20);
      expect(copy.where.length).toBeGreaterThan(3);
    }
  });

  it("MM-010: sin el plan, apagada queda bloqueada y encendida avisa que se apagará", () => {
    expect(planState({ enabled: false, plan_required: true })).toBe("blocked");
    expect(planState({ enabled: true, plan_required: true })).toBe("lost");
    expect(planState({ enabled: true, plan_required: false })).toBeNull();
    // Una base anterior no manda la columna: todo sigue como antes.
    expect(planState({ enabled: false })).toBeNull();
    expect(PLAN_REQUIRED_MESSAGE).toBe(
      "Tu plan no la incluye. Pídela a tu asesor o cambia de plan.",
    );
    expect(PLAN_LOST_MESSAGE).toContain("Se apagará en el próximo ajuste diario");
  });

  it("MM-010: la columna nueva pasa intacta a la lista visible", () => {
    const [f] = visibleFeatures([
      { key: "public_api", enabled: false, locked: false, plan_required: true },
    ]);
    expect(f).toMatchObject({ key: "public_api", plan_required: true });
  });
});
