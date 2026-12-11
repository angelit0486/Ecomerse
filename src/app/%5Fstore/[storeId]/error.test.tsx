// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { default: StorefrontError } = await import("./error");
const { default: RootError } = await import("../../error");

const leak = Object.assign(new Error("connect ETIMEDOUT db.internal:6543 password=x"), {
  digest: "123456",
});

describe("página de error amable de la tienda", () => {
  it("en español, con Reintentar y salidas al inicio y al carrito", () => {
    const html = renderToStaticMarkup(<StorefrontError error={leak} reset={() => {}} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Esta página tardó en cargar");
    expect(html).toContain(">Reintentar</button>");
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/carrito"');
    expect(html).toContain("Código de referencia: <code>123456</code>");
  });

  it("nunca muestra el mensaje interno del error", () => {
    for (const html of [
      renderToStaticMarkup(<StorefrontError error={leak} reset={() => {}} />),
      renderToStaticMarkup(<RootError error={leak} reset={() => {}} />),
    ]) {
      expect(html).not.toContain("ETIMEDOUT");
      expect(html).not.toContain("password");
    }
  });

  it("el respaldo general también tiene Reintentar e inicio, sin marca", () => {
    const html = renderToStaticMarkup(<RootError error={new Error("x")} reset={() => {}} />);
    expect(html).toContain(">Reintentar</button>");
    expect(html).toContain('href="/"');
    expect(html).not.toContain("Código de referencia");
  });
});

describe("reintento automático del aviso de la tienda", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    refresh.mockReset();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("vuelve a cargar sola a los 3 s, una sola vez por página y minuto", () => {
    const reset = vi.fn();
    const first = render(<StorefrontError error={leak} reset={reset} />);
    expect(screen.getByText(/La volvemos a cargar en unos segundos/)).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    first.unmount();

    // El mismo error otra vez en la misma página: solo el botón, sin bucle.
    render(<StorefrontError error={leak} reset={reset} />);
    expect(screen.getByText(/Vuelve a intentarlo en unos segundos/)).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
