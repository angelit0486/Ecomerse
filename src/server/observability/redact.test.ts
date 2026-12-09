import { describe, expect, it } from "vitest";

import { redact, redactString } from "./redact";

describe("redact", () => {
  it("redacta nombres de personas e IP sin tocar nombres de cosas (SEC-09)", () => {
    expect(
      redact({
        customer_name: "Ana López",
        recipient_name: "Luis",
        ip: "203.0.113.7",
        "x-forwarded-for": "203.0.113.7",
        name: "Tienda demo",
        store_name: "Tienda demo",
      }),
    ).toEqual({
      customer_name: "[redactado]",
      recipient_name: "[redactado]",
      ip: "[redactado]",
      "x-forwarded-for": "[redactado]",
      name: "Tienda demo",
      store_name: "Tienda demo",
    });
  });

  it("enmascara tokens en URLs, teléfonos internacionales e IP dentro de textos (SEC-09)", () => {
    const out = redactString(
      "GET /pedido/123?t=abcDEF_123-x&lang=es callback?code=TG-999&state=zzz desde 203.0.113.7 tel +52 55 1234 5678",
    );
    expect(out).toContain("?t=[redactado]&lang=es");
    expect(out).toContain("?code=[redactado]&state=[redactado]");
    expect(out).toContain("203.0.x.x");
    expect(out).toContain("[teléfono]");
    expect(out).not.toMatch(/abcDEF|TG-999|113\.7|1234 5678/);
    // Identificadores comunes no cambian.
    expect(redactString("pedido 1042 de la tienda 7f1c2a")).toBe("pedido 1042 de la tienda 7f1c2a");
  });

  it("redacta claves sensibles a cualquier profundidad", () => {
    const out = redact({
      user: { email: "a@b.com", password: "x", nested: { authorization: "Bearer t" } },
      store_id: "abc",
      apiKey: "k",
      customer_phone: "555",
      shipping_address: { line1: "Calle 1" },
    }) as Record<string, unknown>;
    expect(out).toEqual({
      user: {
        email: "[redactado]",
        password: "[redactado]",
        nested: { authorization: "[redactado]" },
      },
      store_id: "abc",
      apiKey: "[redactado]",
      customer_phone: "[redactado]",
      shipping_address: "[redactado]",
    });
  });

  it("enmascara emails, tokens Bearer, JWT y credenciales en URLs dentro de textos", () => {
    const text =
      "fallo para ana@example.com con Bearer abc.def-123 jwt eyJhbGciOi.eyJzdWIi.c2ln postgres://worker:s3cr3t@db:5432/x";
    const out = redactString(text);
    expect(out).not.toContain("ana@example.com");
    expect(out).not.toContain("abc.def-123");
    expect(out).not.toContain("eyJhbGciOi.eyJzdWIi.c2ln");
    expect(out).not.toContain("s3cr3t");
    expect(out).toContain("[email]");
    expect(out).toContain("Bearer [redactado]");
    expect(out).toContain("[jwt]");
    expect(out).toContain("postgres://worker:[redactado]@db:5432/x");
  });

  it("serializa errores redactando mensaje y stack", () => {
    const error = Object.assign(new Error("no se pudo notificar a ana@example.com"), {
      code: "E1",
    });
    const out = redact(error) as Record<string, unknown>;
    expect(out.name).toBe("Error");
    expect(out.code).toBe("E1");
    expect(out.message).toBe("no se pudo notificar a [email]");
    expect(String(out.stack)).not.toContain("ana@example.com");
  });

  it("de la pila solo deja el primer marco, sin el mensaje (MM-014)", () => {
    const error = new Error("token secreto-mm14 de ana@example.com");
    error.stack = [
      "Error: token secreto-mm14 de ana@example.com",
      "    at sendMail (/app/mail.ts:10:5)",
      "    at handler (/app/route.ts:3:1)",
    ].join("\n");
    const out = redact(error) as Record<string, unknown>;
    expect(out.stack).toBe("at sendMail (/app/mail.ts:10:5)");
    const noFrames = Object.assign(new Error("x"), { stack: "Error: x" });
    expect((redact(noFrames) as Record<string, unknown>).stack).toBeUndefined();
  });

  it("tolera referencias circulares, profundidad excesiva y arreglos grandes", () => {
    const a: Record<string, unknown> = { name: "a" };
    a.self = a;
    expect((redact(a) as Record<string, unknown>).self).toBe("[circular]");

    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 12; i += 1) deep = { child: deep };
    expect(JSON.stringify(redact(deep))).toContain("[profundidad]");

    const big = redact(Array.from({ length: 60 }, (_, i) => i)) as unknown[];
    expect(big).toHaveLength(51);
    expect(big.at(-1)).toBe("[+10]");
  });
});
