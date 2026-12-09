// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CARD_ERROR, CARD_FORBIDDEN, CARD_OFF, cardOk } from "@/lib/dashboard/home-insights";
import { compareProfit, INCOMPLETE_COMPARE_NOTE } from "@/lib/profit/compare";
import type { DashboardProfit } from "@/lib/profit/dashboard";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { ProfitHomeCard } = await import("./profit-home-card");

afterEach(cleanup);

const money = (c: number) => `$${(c / 100).toFixed(2)}`;
const current: DashboardProfit = {
  from: "2026-11-10",
  to: "2026-12-09",
  orders: 5,
  net_orders: 3,
  orders_excluded: 2,
  net_profit: 6500,
  real_fees_enabled: false,
  payments_with_actual_fee: 0,
  payments_with_estimated_fee: 5,
};
const props = {
  money,
  reportHref: "/admin/t/rentabilidad?rango=30",
  retryHref: "/admin/t?rango=30",
};

describe("ProfitHomeCard", () => {
  it("sin permiso de costos no se dibuja", () => {
    const { container } = render(<ProfitHomeCard state={CARD_FORBIDDEN} {...props} />);
    expect(container.innerHTML).toBe("");
  });

  it("con el interruptor apagado no se dibuja", () => {
    const { container } = render(<ProfitHomeCard state={CARD_OFF} {...props} />);
    expect(container.innerHTML).toBe("");
  });

  it("un fallo se queda en su tarjeta, sin un $0 inventado", () => {
    render(<ProfitHomeCard state={CARD_ERROR} {...props} />);
    expect(screen.getByRole("heading", { name: "Utilidad neta" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("No pudimos cargar tu utilidad neta.");
    expect(screen.queryByTestId("profit-value")).toBeNull();
    expect(screen.getByRole("link", { name: "Reintenta" }).getAttribute("href")).toBe(
      "/admin/t?rango=30",
    );
  });

  it("muestra la neta, la comparación, los excluidos y enlaza a Rentabilidad con el rango", () => {
    render(
      <ProfitHomeCard
        state={cardOk({
          current,
          delta: compareProfit(6500, 5000, 4, money),
          compareNote: null,
          incompleteNote: INCOMPLETE_COMPARE_NOTE,
        })}
        {...props}
      />,
    );
    expect(screen.getByTestId("profit-value").textContent).toBe("$65.00");
    expect(screen.getByText(/De 3 pedidos con todos sus costos\./)).toBeTruthy();
    expect(screen.getByText(/Comisión de pago estimada\./)).toBeTruthy();
    expect(screen.getByText(/↑ \+30 % vs\. periodo anterior/)).toBeTruthy();
    expect(screen.getByText(INCOMPLETE_COMPARE_NOTE)).toBeTruthy();
    expect(screen.getByText("2 pedidos quedan fuera: les falta algún costo.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ver rentabilidad" }).getAttribute("href")).toBe(
      "/admin/t/rentabilidad?rango=30",
    );
  });

  it("sin rango anterior comparable lo explica", () => {
    render(
      <ProfitHomeCard
        state={cardOk({
          current: { ...current, orders_excluded: 0 },
          delta: null,
          compareNote: "No se pudo cargar el periodo anterior para comparar.",
          incompleteNote: null,
        })}
        {...props}
      />,
    );
    expect(screen.getByText("No se pudo cargar el periodo anterior para comparar.")).toBeTruthy();
    expect(screen.queryByText(/quedan fuera/)).toBeNull();
  });

  it("sin pedidos pagados lo dice en vez de pintar $0", () => {
    render(
      <ProfitHomeCard
        state={cardOk({
          current: { ...current, orders: 0, net_orders: 0, orders_excluded: 0, net_profit: 0 },
          delta: null,
          compareNote: null,
          incompleteNote: null,
        })}
        {...props}
      />,
    );
    expect(screen.getByText(/Aún no hay pedidos pagados en este periodo/)).toBeTruthy();
    expect(screen.queryByTestId("profit-value")).toBeNull();
  });
});
