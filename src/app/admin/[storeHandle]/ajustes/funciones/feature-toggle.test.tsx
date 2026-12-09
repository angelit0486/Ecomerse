import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ setStoreFeature: async () => ({}) }));

const { FeatureToggle } = await import("./feature-toggle");

/** MM-010: una función que el plan no incluye se ve bloqueada y sin interruptor. */
function html(props: { enabled: boolean; planRequired?: boolean; locked?: boolean }) {
  return renderToStaticMarkup(
    <FeatureToggle
      storeHandle="t"
      featureKey="public_api"
      title="API pública"
      description="Conecta herramientas de terceros con tu tienda."
      where="Ajustes → Integraciones"
      enabled={props.enabled}
      locked={props.locked ?? false}
      canEdit
      {...(props.planRequired === undefined ? {} : { planRequired: props.planRequired })}
    />,
  );
}

describe("Ajustes → Funciones: plan (MM-010)", () => {
  it("sin el plan y apagada: el aviso y ningún botón", () => {
    const out = html({ enabled: false, planRequired: true });
    expect(out).toContain("Tu plan no la incluye. Pídela a tu asesor o cambia de plan.");
    expect(out).not.toContain("<button");
  });

  it("encendida y el plan ya no la cubre: avisa el apagado y deja apagarla", () => {
    const out = html({ enabled: true, planRequired: true });
    expect(out).toContain("Se apagará en el próximo ajuste diario");
    expect(out).toContain("Apagar api pública");
  });

  it("con el plan (o sin la columna): igual que antes", () => {
    for (const out of [html({ enabled: false, planRequired: false }), html({ enabled: false })]) {
      expect(out).toContain("Encender api pública");
      expect(out).not.toContain("Tu plan no la incluye");
    }
  });
});
