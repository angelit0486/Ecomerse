import { expect, test } from "@playwright/test";

import {
  accessTokenFrom,
  admin,
  API,
  createAuthUser,
  createTenant,
  enrollTotp,
  enterEmailCode,
  expectNoSeriousA11yViolations,
  loginNewStaff,
  MAIL,
  readInvitationLink,
  runJobs,
  uniq,
} from "./support";

/**
 * F2-T12: consola de plataforma mínima. platform_admin crea tenants, suspende y
 * concede soporte con motivo; platform_support solo lee y no puede crear
 * tenants; un tenant no ve la consola.
 */
const run = uniq();
const adminEmail = `padmin-${run}@platform.test`;
const supportEmail = `psoporte-${run}@platform.test`;
const ownerEmail = `duena-p-${run}@example.test`;
const newOwnerEmail = `nuevo-dueno-${run}@example.test`;
let tenant: Awaited<ReturnType<typeof createTenant>>;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const adminId = await createAuthUser(adminEmail);
  const supportId = await createAuthUser(supportEmail);
  await admin`insert into public.platform_staff (user_id, role)
              values (${adminId}, 'platform_admin'), (${supportId}, 'platform_support')`;
  tenant = await createTenant(`p${run}`, await createAuthUser(ownerEmail));
});

test("platform_admin: crea un tenant, suspende y concede soporte con motivo", async ({
  page,
  browser,
}) => {
  await loginNewStaff(page, adminEmail);
  await page.getByRole("link", { name: "Ir a la consola de plataforma" }).click();
  await expect(page.getByRole("heading", { name: "Organizaciones" })).toBeVisible();

  // Pulido (D-2): en el celular la consola cabe en 375 px y sus enlaces miden 44 px.
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  const consoleNav = page.getByRole("navigation", { name: "Consola de plataforma" });
  for (const name of ["Organizaciones", "Soporte", "Cumplimiento", "Trabajos", "Salud"]) {
    const box = (await consoleNav.getByRole("link", { name }).boundingBox())!;
    expect(box.height, name).toBeGreaterThanOrEqual(44);
  }
  const create = page.getByRole("link", { name: "Crear organización y tienda" });
  expect((await create.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.setViewportSize(viewport);

  // Alta asistida → invitación al dueño.
  await page.getByRole("link", { name: "Crear organización y tienda" }).click();
  await page.getByLabel("Nombre de la organización").fill(`Nueva ${run}`);
  await page.getByLabel("Slug de la organización").fill(`nueva-${run}`);
  await page.getByLabel("Email del dueño").fill(newOwnerEmail);
  await page.getByLabel("Nombre de la tienda").fill(`Tienda Nueva ${run}`);
  await page.getByLabel("Dirección de la tienda (handle)").fill(`nueva-${run}`);
  await page.getByRole("combobox", { name: "Plan" }).selectOption({ label: "e2e_plan" });
  await page.getByRole("button", { name: "Crear organización y tienda" }).click();
  await expect(page.getByText(`Tienda creada en nueva-${run}.tiendas.localhost.`)).toBeVisible();
  await runJobs();
  const invitation = await readInvitationLink(newOwnerEmail);
  expect(invitation).toMatch(/\/invitacion\/[0-9a-f]{64}$/);

  // El dueño acepta: cuenta nueva por invitación → 2FA → su tienda en borrador.
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await owner.goto(invitation);
  const sentAt = Date.now() - 1000;
  await owner.getByRole("button", { name: "Enviarme un código" }).click();
  await enterEmailCode(owner, newOwnerEmail, sentAt);
  await enrollTotp(owner);
  await owner.getByRole("button", { name: "Aceptar invitación" }).click();
  await expect(owner).toHaveURL(new RegExp(`/admin/nueva-${run}$`));
  await expect(owner.getByText("Dueño de la organización")).toBeVisible();
  await expect(owner.getByRole("link", { name: "Configurar tienda" })).toBeVisible();
  await ownerContext.close();

  // Suspender y reactivar con motivo.
  await page.goto(`/platform?q=org-p${run}`);
  const row = page.getByRole("row", { name: new RegExp(`Org P${run}`, "i") });
  await row.getByRole("button", { name: "Suspender" }).click();
  await page.getByRole("dialog").getByLabel("Motivo").fill("Contracargos reportados por el banco");
  await page.getByRole("dialog").getByRole("button", { name: "Suspender" }).click();
  await expect(page.getByRole("dialog").getByText("Organización suspendida.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(row).toContainText("Suspendida");
  await row.getByRole("button", { name: "Reactivar" }).click();
  await page.getByRole("dialog").getByLabel("Motivo").fill("Aclaración recibida y verificada");
  await page.getByRole("dialog").getByRole("button", { name: "Reactivar" }).click();
  await expect(page.getByRole("dialog").getByText("Organización reactivada.")).toBeVisible();

  // Concesión de soporte con motivo → aviso al dueño.
  await page.goto("/platform/soporte");
  await page.getByLabel("Buscar tienda u organización").fill(tenant.name);
  await page.getByLabel("Buscar tienda u organización").press("Enter");
  await expect(page).toHaveURL(/tienda=/);
  const storeSelect = page.getByRole("combobox", { name: "Tienda", exact: true });
  const storeLabel = await storeSelect
    .locator("option", { hasText: tenant.name })
    .first()
    .textContent();
  await storeSelect.selectOption({ label: storeLabel! });
  await page
    .getByRole("combobox", { name: "Persona de soporte" })
    .selectOption({ label: supportEmail });
  await page.getByLabel("Motivo").fill("Ticket 42: la dueña no ve sus pedidos del día");
  await page.getByRole("button", { name: "Conceder acceso de solo lectura" }).click();
  await expect(page.getByText("Acceso concedido. Avisamos al dueño de la tienda.")).toBeVisible();
  await expect(page.getByRole("table", { name: /Accesos vigentes/ })).toContainText(supportEmail);

  await runJobs();
  let notice = 0;
  for (let i = 0; i < 40 && notice === 0; i += 1) {
    const res = await fetch(
      `${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${ownerEmail}`)}`,
    );
    notice = ((await res.json()) as { messages: { Subject: string }[] }).messages.filter((m) =>
      m.Subject.startsWith("Acceso de soporte"),
    ).length;
    if (notice === 0) await new Promise((r) => setTimeout(r, 250));
  }
  expect(notice).toBe(1);
});

test("platform_support: solo lectura, sin crear tenants; entra a la tienda concedida", async ({
  page,
  context,
}) => {
  await loginNewStaff(page, supportEmail);
  await page.goto("/platform");
  await expect(page.getByRole("heading", { name: "Organizaciones" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Crear organización y tienda" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Suspender" })).toHaveCount(0);
  expect((await page.goto("/platform/organizaciones/nueva"))?.status()).toBe(404);

  // Acción forzada contra la API: 403.
  const token = await accessTokenFrom(context);
  const forced = await fetch(`${API}/rest/v1/rpc/platform_create_organization_with_store`, {
    method: "POST",
    headers: {
      apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      p_org_name: "X",
      p_org_slug: `x-${run}`,
      p_org_country: "MX",
      p_owner_email: "x@example.test",
      p_store_name: "X",
      p_store_handle: `x-${run}`,
      p_plan_key: "e2e_plan",
    }),
  });
  expect(forced.status).toBe(403);

  // Con la concesión: la tienda en modo soporte, auditado.
  await page.goto(`/admin/${tenant.handle}`);
  await expect(page.getByText(/Acceso de soporte: solo lectura/)).toBeVisible();
  const [views] = await admin<{ n: number }[]>`
    select count(*)::int as n from audit.audit_logs
     where action = 'support_session.page_viewed' and store_id = ${tenant.storeId}`;
  expect(views!.n).toBeGreaterThan(0);
});

test("un tenant no ve la consola", async ({ page }) => {
  const email = `tenant-${run}@example.test`;
  await createTenant(`q${run}`, await createAuthUser(email));
  await loginNewStaff(page, email);
  await expect(page.getByRole("link", { name: "Ir a la consola de plataforma" })).toHaveCount(0);
  expect((await page.goto("/platform"))?.status()).toBe(404);
});

test("trabajos fallidos: se ven sin su contenido y se vuelven a la cola (paso 17)", async ({
  page,
}) => {
  const email = `padmin2-${run}@platform.test`;
  await admin`insert into public.platform_staff (user_id, role)
              values (${await createAuthUser(email)}, 'platform_admin')`;
  // Tienda propia: las pruebas anteriores suspenden o cierran la de arriba.
  const shop = await createTenant(`j${run}`, await createAuthUser(`duena-j-${run}@example.test`));
  const [job] = await admin<{ id: string }[]>`
    insert into system.jobs (store_id, type, payload, status, attempts, max_attempts, last_error, finished_at)
    values (${shop.storeId}, 'order.paid', '{"to":"privado@cliente.test"}', 'dead', 8, 8,
            'Resend respondió 401', now())
    returning id`;
  await loginNewStaff(page, email);
  await page.goto("/platform/trabajos");
  const row = page.getByRole("row").filter({ hasText: "Resend respondió 401" });
  await expect(row).toContainText("Correo: pedido pagado");
  await expect(row).toContainText(shop.name);
  await expect(page.getByText("privado@cliente.test")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);

  await row.getByRole("button", { name: "Reintentar" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Trabajo de vuelta en la cola." }),
  ).toBeVisible();
  const [after] = await admin<{ attempts: number }[]>`
    select attempts from system.jobs where id = ${job!.id}`;
  // Volvió a la cola con los intentos en cero. La pasada inmediata puede tomarlo y,
  // como su payload es de prueba, fallar de nuevo: por eso se miran los intentos.
  expect(after!.attempts).toBeLessThan(8);
});

test("salud: soporte ve los problemas con qué hacer, sin datos privados (F1.6)", async ({
  page,
}) => {
  const email = `psalud-${run}@platform.test`;
  await admin`insert into public.platform_staff (user_id, role)
              values (${await createAuthUser(email)}, 'platform_support')`;
  await admin`insert into system.jobs (type, payload, status, attempts, max_attempts, last_error, finished_at)
              values ('order.paid', '{"to":"salud-privado@cliente.test"}', 'dead', 8, 8, 'Resend 401', now())`;
  await loginNewStaff(page, email);
  await page.goto("/platform/salud");
  await expect(page.getByRole("heading", { name: "Salud de la plataforma" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText(/Hay avisos|Atención urgente/);
  await expect(page.getByText(/trabajo\(s\) fallido\(s\) en 24 h/)).toBeVisible();
  await expect(page.getByText(/Consola → Trabajos/)).toBeVisible();
  await expect(page.getByText("salud-privado@cliente.test")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Ver y reintentar en Trabajos" })).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

test("salud: Operación muestra chequeos degradados y en falla solo a la plataforma (MM-012)", async ({
  page,
  browser,
}) => {
  const email = `pops-${run}@platform.test`;
  await admin`insert into public.platform_staff (user_id, role)
              values (${await createAuthUser(email)}, 'platform_admin')`;
  // Degradado: un trabajo muerto reciente. En falla: la purga diaria sin éxito en 73 h
  // (se restaura al final: la base del stack es compartida).
  await admin`insert into system.jobs (type, payload, status, attempts, max_attempts, last_error, finished_at)
              values ('order.paid', '{}', 'dead', 8, 8, 'x', now())`;
  const [before] = await admin<{ last_ok_at: Date | null; last_run_at: Date; runs: number }[]>`
    select last_ok_at, last_run_at, runs::int as runs from system.ops_heartbeats where task = 'webhooks.purge'`;
  await admin`insert into system.ops_heartbeats (task, last_run_at, last_ok_at, runs)
              values ('webhooks.purge', now(), now() - interval '73 hours', 1)
              on conflict (task) do update set last_ok_at = excluded.last_ok_at`;
  try {
    await loginNewStaff(page, email);
    await page.goto("/platform/salud");
    const ops = page.getByRole("region", { name: "Operación" });
    await expect(ops).toBeVisible();
    await expect(ops.locator('[data-check="jobs.dead"]')).toContainText("Revisar");
    await expect(ops.locator('[data-check="heartbeat.webhooks.purge"]')).toContainText("Falla");
    await expect(ops.getByText("La tarea diaria no ha terminado bien en 72 horas.")).toBeVisible();
    await expect(ops.getByText(/chequeos necesitan revisión/)).toBeVisible();
    await expect(ops.getByText("Conteos de toda la plataforma")).toBeVisible();
    await expectNoSeriousA11yViolations(page);

    // Alguien fuera de la plataforma (la dueña de una tienda) no ve la consola.
    const tenantEmail = `tenant-ops-${run}@example.test`;
    await createTenant(`o${run}`, await createAuthUser(tenantEmail));
    const other = await browser.newPage();
    await loginNewStaff(other, tenantEmail);
    expect((await other.goto("/platform/salud"))?.status()).toBe(404);
    await other.close();
  } finally {
    if (before) {
      await admin`update system.ops_heartbeats
                     set last_ok_at = ${before.last_ok_at}, last_run_at = ${before.last_run_at}, runs = ${before.runs}
                   where task = 'webhooks.purge'`;
    } else {
      await admin`delete from system.ops_heartbeats where task = 'webhooks.purge'`;
    }
  }
});

test("salud: soporte de plataforma ve el aviso de Operación, no el detalle (MM-012)", async ({
  page,
}) => {
  const email = `psoporte-ops-${run}@platform.test`;
  await admin`insert into public.platform_staff (user_id, role)
              values (${await createAuthUser(email)}, 'platform_support')`;
  await loginNewStaff(page, email);
  await page.goto("/platform/salud");
  const ops = page.getByRole("region", { name: "Operación" });
  await expect(
    ops.getByText("El detalle de la operación lo ven dueño y administración de la plataforma."),
  ).toBeVisible();
});

test("métricas: administración ve ventas, suscripciones y el periodo (F4)", async ({ page }) => {
  const email = `pmetricas-${run}@platform.test`;
  await admin`insert into public.platform_staff (user_id, role)
              values (${await createAuthUser(email)}, 'platform_admin')`;
  await loginNewStaff(page, email);
  await page.goto("/platform");
  await page.getByRole("link", { name: "Métricas" }).click();
  await expect(page.getByRole("heading", { name: "Métricas", level: 1 })).toBeVisible();
  await expect(page.getByText("Organizaciones activas")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Suscripciones" })).toBeVisible();
  await expect(page.getByText("Ingreso mensual recurrente (MRR)")).toBeVisible();
  await page.getByRole("link", { name: "7 días" }).click();
  await expect(page).toHaveURL(/dias=7/);
  await expect(page.getByRole("link", { name: "7 días" })).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "Ventas de las tiendas en 7 días" }),
  ).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

test("métricas: soporte no ve el enlace ni la página", async ({ page }) => {
  const email = `pmetricas-sop-${run}@platform.test`;
  await admin`insert into public.platform_staff (user_id, role)
              values (${await createAuthUser(email)}, 'platform_support')`;
  await loginNewStaff(page, email);
  await page.goto("/platform");
  await expect(page.getByRole("link", { name: "Salud" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Métricas" })).toHaveCount(0);
  const resp = await page.goto("/platform/metricas");
  expect(resp?.status()).toBe(404);
});

test("precios de un plan: se capturan en la consola y se validan (ADR-044)", async ({ page }) => {
  const email = `pprecios-${run}@platform.test`;
  const key = `pp_${run.replace(/[^a-z0-9]/g, "")}`.slice(0, 30);
  await admin`insert into public.platform_staff (user_id, role)
              values (${await createAuthUser(email)}, 'platform_admin')`;
  await admin`insert into public.plans (key, name, status, sort) values (${key}, ${`Precio ${run}`}, 'hidden', 99)`;
  await loginNewStaff(page, email);
  await page.goto("/platform/planes");
  const card = page.getByRole("listitem").filter({ hasText: `Precio ${run}` });
  await expect(card.getByText("Sin precio")).toBeVisible();
  await card.getByText(`Precios de Precio ${run}`).click();
  await card.getByLabel(`Precio mensual de Precio ${run}`).fill("abc");
  await card.getByRole("button", { name: "Guardar precios" }).click();
  await expect(card.getByText("Escribe un importe como 499 o 499.00.")).toBeVisible();
  await card.getByLabel(`Precio mensual de Precio ${run}`).fill("499");
  await card.getByLabel(`Precio anual de Precio ${run}`).fill("4,790.00");
  await card.getByLabel(`Días de prueba de Precio ${run}`).fill("14");
  await card.getByRole("button", { name: "Guardar precios" }).click();
  await expect(
    card.getByText("$499.00 al mes · $4,790.00 al año · 14 días de prueba"),
  ).toBeVisible();
  const [plan] = await admin<{ m: string; a: string; t: number }[]>`
    select price_monthly::text m, price_annual::text a, trial_days t from public.plans where key = ${key}`;
  expect(plan).toEqual({ m: "49900", a: "479000", t: 14 });
  await expectNoSeriousA11yViolations(page);
});
