import { expect, test } from "@playwright/test";

import {
  admin,
  createAuthUser,
  createTenant,
  expectNoSeriousA11yViolations,
  grantPlanFeatures,
  loginNewStaff,
  uniq,
} from "./support";

/**
 * Estado de integraciones (MM-017 B2): la dueña ve su cuenta de pagos real (una
 * de prueba no cuenta desde MM-018 A.2) con un
 * aviso sin procesar desde hace 2 horas y la API pública con una entrega
 * vencida, las dos en «Atención». Un miembro sin `payments.manage` ni
 * `store.update` recibe 404.
 */
const run = uniq();

test("la dueña ve «Atención» en pagos y en la API; un miembro sin permisos, 404", async ({
  page,
}) => {
  const ownerEmail = `estado-${run}@example.test`;
  const ownerId = await createAuthUser(ownerEmail);
  const t = await createTenant(`es${run}`, ownerId);
  await grantPlanFeatures(t.storeId);
  await admin`
    insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
    values ('public_api', 'store', ${t.storeId}, true, app.store_toggle_reason())
    on conflict (flag_key, scope, scope_id) do update set enabled = true`;

  const [acct] = await admin<{ id: string }[]>`
    insert into public.payment_accounts (store_id, provider, mode, status, display_name, public_config)
    values (${t.storeId}, 'stripe', 'test', 'active', 'Pasarela E2E',
            '{"stripe_account_id":"acct_E2Etest0001"}') returning id`;
  await admin`
    insert into public.payment_events (store_id, payment_account_id, provider_event_id, type, payload,
                                       signed_at, received_at)
    values (${t.storeId}, ${acct!.id}, ${`ev-${run}`}, 'payment.updated', '{}', now(),
            now() - interval '2 hours')`;

  await admin`
    insert into public.store_api_keys (store_id, name, key_prefix, key_hash, scopes)
    values (${t.storeId}, 'ERP', ${`pruva_${run}${run.slice(0, 4)}`}, ${"e".repeat(64)}, '{orders:read}')`;
  const [ep] = await admin<{ id: string }[]>`
    insert into public.webhook_endpoints (store_id, url, events, secret_ciphertext, active)
    values (${t.storeId}, 'https://hooks.example.test/estado', '{order.paid}', 'v1.iv.tag.ct', true)
    returning id`;
  await admin`
    insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload, status,
                                           attempts, next_attempt_at)
    values (${t.storeId}, ${ep!.id}, gen_random_uuid(), 'order.paid', '{}', 'pending', 1,
            now() - interval '1 hour')`;

  await loginNewStaff(page, ownerEmail);
  const base = `/admin/${t.handle}`;

  // Se llega desde Integraciones.
  await page.goto(`${base}/ajustes/integraciones`);
  await page.getByRole("link", { name: "Estado de integraciones" }).first().click();
  await expect(page).toHaveURL(new RegExp(`${base}/ajustes/estado$`));
  await expect(
    page.getByRole("heading", { name: "Estado de integraciones", level: 1 }),
  ).toBeVisible();

  const list = page.getByRole("list", { name: "Integraciones" });
  const pay = list.getByRole("listitem").filter({ hasText: "Pasarela E2E" });
  await expect(pay.getByRole("heading")).toHaveText("Pasarela E2E: Atención");
  await expect(pay).toContainText("! Atención");
  await expect(pay).toContainText("Hay avisos sin procesar desde hace más de 1 hora.");
  await expect(pay.getByRole("link", { name: "Ir a Pagos" })).toHaveAttribute(
    "href",
    `${base}/ajustes/pagos`,
  );

  const apiItem = list.getByRole("listitem").filter({ hasText: "API pública" });
  await expect(apiItem.getByRole("heading")).toHaveText("API pública: Atención");
  await expect(apiItem).toContainText("1 entrega detenida o fallida.");

  // Nada reservado en la página.
  const text = (await page.locator("main").textContent()) ?? "";
  expect(text).not.toContain("hooks.example.test");
  expect(text).not.toContain("pruva_");
  // Sin acciones nuevas: los botones del menú del panel no cuentan.
  await expect(list.getByRole("button")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);

  // Un miembro con solo lectura de la tienda no tiene la página.
  const viewerEmail = `estado-viewer-${run}@example.test`;
  const viewerId = await createAuthUser(viewerEmail);
  await admin`insert into public.organization_members (organization_id, user_id, role)
              values (${t.orgId}, ${viewerId}, 'org_member')`;
  await admin`insert into public.store_members (store_id, user_id, role_id)
              select ${t.storeId}, ${viewerId}, r.id from public.roles r
               where r.key = 'viewer' and r.organization_id is null`;
  await page.context().clearCookies();
  await loginNewStaff(page, viewerEmail);
  expect((await page.goto(`${base}/ajustes/estado`))?.status()).toBe(404);
});
