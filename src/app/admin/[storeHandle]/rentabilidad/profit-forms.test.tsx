// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ result: {} as unknown }));

vi.mock("./actions", () => ({
  saveProfitFee: async () => ({}),
  saveShippingCost: async () => ({}),
  saveSafetyMargin: async () => ({}),
  reactivateSafetyProduct: async () => {
    if (mocks.result instanceof Error) throw mocks.result;
    return mocks.result;
  },
}));

const { ReactivatedNotice, ReactivateProductButton } = await import("./profit-forms");

afterEach(cleanup);

function renderList(show = true) {
  return render(
    <ReactivatedNotice>
      {show ? <ReactivateProductButton storeHandle="t" productId="p" title="Taza" /> : null}
    </ReactivatedNotice>,
  );
}

describe("Reactivar (margen de seguridad)", () => {
  it("la confirmación sigue visible aunque la fila desaparezca", async () => {
    mocks.result = { ok: true, message: "Producto reactivado." };
    const ui = renderList();
    fireEvent.click(screen.getByRole("button", { name: "Reactivar Taza" }));
    expect(await screen.findByText("Producto reactivado: Taza.")).toBeTruthy();
    ui.rerender(<ReactivatedNotice>{null}</ReactivatedNotice>);
    expect(screen.getByRole("status").textContent).toBe("Producto reactivado: Taza.");
  });

  it("un error (sin permiso) se muestra como alerta", async () => {
    mocks.result = { error: "No tienes permiso para publicar productos." };
    renderList();
    fireEvent.click(screen.getByRole("button", { name: "Reactivar Taza" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "No tienes permiso para publicar productos.",
    );
  });

  it("si la llamada falla, lo dice", async () => {
    mocks.result = new Error("red");
    renderList();
    fireEvent.click(screen.getByRole("button", { name: "Reactivar Taza" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/No se pudo reactivar/);
  });
});
