import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { COPY_PARTS } from "@/lib/templates/copy-structure";
import { STORE_TEMPLATES } from "@/lib/templates/store-templates";
import { ThemeSettingsV2, type ThemeSettings } from "@/lib/theme/schema";
import { hasPermission } from "@/server/auth/context";
import { getStoreContextForPage } from "@/server/auth/store-context-page";
import { storeShareText } from "@/lib/share/share";
import { previewUrl } from "@/server/storefront/preview-url";
import { canonicalUrl } from "@/server/storefront/seo";
import { createSupabaseServerClient } from "@/server/supabase/server";

import { publicMediaUrl } from "@/server/catalog/queries";
import { fiveDayPlan } from "@/lib/onboarding/five-day-plan";
import { launchProgress, launchSteps, type LaunchIssue } from "@/lib/onboarding/launch-steps";
import { loadLaunchInput } from "@/server/onboarding/launch-guide";

import { ShareTools } from "../_shared/share-tools";
import { loadSiblingStores } from "../_shared/sibling-stores";
import { TIMEZONES } from "../_shared/timezones";
import { BrandForm } from "../apariencia/forms";
import { CopyStructureForm } from "./copy-structure-form";
import { ProfileForm } from "./forms";
import { FiveDayPlanView } from "./five-day-plan";
import { LaunchButton, ManualPaymentForm } from "./launch-forms";
import { LogoForm, type LogoCandidate } from "./logo-form";
import { SamplesNotice, TemplateForm } from "./template-form";

// H3 (Orden 10, M7): finalizeLogoUpload (vía finalizePanelUpload) arranca la cola (processQueueSoon) y la
// pasada corre en esta función hasta 55 s. Ver docs/runbooks/operacion-de-colas.md §2.
export const maxDuration = 60;

export const metadata: Metadata = { title: "Configura tu tienda" };

type Props = { params: Promise<{ storeHandle: string }> };

/** Dónde se resuelve cada pendiente del checklist (§14.3). */
function issueHref(base: string, code: string): string {
  if (code === "payment_method") return "#paso-pagos";
  if (code === "contact") return "#paso-datos";
  if (code === "active_product") return `${base}/productos`;
  if (code === "shipping_zone") return `${base}/envios`;
  if (code === "compliance_profile") return `${base}/ajustes/cumplimiento`;
  if (code === "sample_products") return "#paso-plantilla";
  return `${base}/contenido`;
}

export default async function OnboardingPage({ params }: Props) {
  const { storeHandle } = await params;
  const ctx = await getStoreContextForPage(storeHandle);
  const canEditProfile = hasPermission(ctx, "store.update");
  const copyParts = COPY_PARTS.filter((p) => hasPermission(ctx, p.permission)).map(
    ({ key, label }) => ({ key, label }),
  );
  const siblings = copyParts.length > 0 ? await loadSiblingStores(ctx.store.id) : [];
  const canEditBranding = hasPermission(ctx, "appearance.manage");
  const canManagePayments = hasPermission(ctx, "payments.manage");
  const canApplyTemplate =
    canEditBranding &&
    hasPermission(ctx, "categories.manage") &&
    hasPermission(ctx, "products.create");
  if (!canEditProfile && !canEditBranding) notFound();

  const supabase = await createSupabaseServerClient();
  const [{ data: store }, { data: theme }, { data: domain }, { data: logoMedia }] =
    await Promise.all([
      supabase
        .from("stores")
        .select(
          "name, contact_email, contact_phone, timezone, currency, tax_rate_bps, prices_include_tax",
        )
        .eq("id", ctx.store.id)
        .single(),
      supabase
        .from("store_themes")
        .select("settings, draft_settings, logo_media_id, draft_logo_media_id, draft_revision")
        .eq("store_id", ctx.store.id)
        .maybeSingle(),
      supabase
        .from("store_domains")
        .select("hostname, type, status")
        .eq("store_id", ctx.store.id)
        .eq("is_primary", true)
        .maybeSingle(),
      supabase
        .from("media")
        .select("id, status, storage_path")
        .eq("store_id", ctx.store.id)
        .eq("owner_type", "store_branding")
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(10),
    ]);
  const [launchInput, { data: manual }] = await Promise.all([
    loadLaunchInput(supabase, ctx.store),
    hasPermission(ctx, "payments.read")
      ? supabase
          .from("payment_accounts")
          .select("display_name, status, public_config")
          .eq("store_id", ctx.store.id)
          .eq("provider", "manual")
          .order("created_at")
          .limit(1)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  // Sin el estado real no se dibuja un avance inventado: la página de error ofrece reintentar.
  if (!launchInput) throw new Error("No se pudo revisar el estado de la tienda.");
  const issues: readonly LaunchIssue[] = launchInput.issues;
  const sampleCount = launchInput.sampleCount;
  const paymentsDone = !issues.some((i) => i.code === "payment_method");
  const launched = launchInput.launched;
  const logos: Array<LogoCandidate & { path: string }> = (
    (logoMedia ?? []) as { id: string; status: LogoCandidate["status"]; storage_path: string }[]
  ).map((m) => ({
    id: m.id,
    status: m.status,
    path: m.storage_path,
    url: m.status === "ready" ? publicMediaUrl(m.storage_path) : null,
  }));
  // El borrador manda; sin borrador, el logo publicado.
  const currentLogoId = theme?.draft_settings ? theme?.draft_logo_media_id : theme?.logo_media_id;
  let currentLogo = logos.find((l) => l.id === currentLogoId && l.url);
  if (!currentLogo && currentLogoId) {
    // El logo vigente puede ser más antiguo que las últimas subidas.
    const { data: row } = await supabase
      .from("media")
      .select("id, status, storage_path")
      .eq("store_id", ctx.store.id)
      .eq("id", currentLogoId)
      .eq("status", "ready")
      .is("deleted_at", null)
      .maybeSingle();
    if (row) {
      currentLogo = {
        id: row.id,
        status: "ready",
        path: row.storage_path,
        url: publicMediaUrl(row.storage_path),
      };
    }
  }
  // Mismo análisis que Apariencia: el formulario de marca es el mismo.
  const parsedSettings = ThemeSettingsV2.safeParse(theme?.draft_settings ?? theme?.settings ?? {});
  const settings: ThemeSettings = parsedSettings.success ? parsedSettings.data : {};
  const steps = launchSteps(launchInput);
  const progress = launchProgress(steps);
  const plan = fiveDayPlan(steps);
  const next = progress.next;

  return (
    <section className="space-y-8">
      <header className="space-y-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Configura tu tienda</h1>
          <p className="text-sm text-fg-muted">
            Sigue los pasos en orden. Los marcados «Necesario» hacen falta para publicar; los demás
            hacen que tu tienda se vea y cobre mejor.
          </p>
        </div>
        <div className="space-y-1.5">
          <p className="flex items-baseline justify-between gap-3 text-sm font-medium">
            <span id="avance-configuracion">
              {progress.done} de {progress.total} pasos listos
            </span>
            <span className="tabular-nums text-fg-muted">{progress.percent} %</span>
          </p>
          <progress
            aria-labelledby="avance-configuracion"
            max={progress.total}
            value={progress.done}
            className="h-2 w-full overflow-hidden rounded-full [&::-moz-progress-bar]:bg-success [&::-webkit-progress-bar]:bg-border [&::-webkit-progress-value]:bg-success"
          />
        </div>
        {next ? (
          <section
            aria-labelledby="siguiente-paso"
            className="flex flex-col gap-3 rounded-md border border-accent bg-surface p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="space-y-1">
              <p className="text-[13px] font-medium text-fg-muted">
                {launched ? "Sugerencia" : "Siguiente paso"}
              </p>
              <h2 id="siguiente-paso" className="text-base font-semibold">
                {next.title}
              </h2>
              <p className="max-w-prose text-sm text-fg-muted">{next.why}</p>
            </div>
            <a
              href={next.href}
              className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover"
            >
              {next.key === "publish" ? "Ir a publicar" : `Ir a ${next.title.toLowerCase()}`}
            </a>
          </section>
        ) : null}
        <FiveDayPlanView plan={plan} />
        <ol className="grid gap-2 sm:grid-cols-2" aria-label="Pasos de configuración">
          {steps.map((step, i) => {
            const isNext = next?.key === step.key;
            const tag = step.done
              ? "✓ Listo"
              : step.optional
                ? "Opcional"
                : step.required
                  ? "Necesario"
                  : "Recomendado";
            return (
              <li key={step.key}>
                <a
                  href={step.href}
                  aria-current={isNext ? "step" : undefined}
                  className="flex min-h-11 items-start gap-3 rounded-md border border-border p-3 text-sm hover:bg-canvas aria-[current=step]:border-accent"
                >
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-[12px] font-semibold tabular-nums ${
                      step.done ? "border-success text-success" : "border-border text-fg-muted"
                    }`}
                  >
                    {step.done ? "✓" : i + 1}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-medium">{step.title}</span>
                    <span className="text-[13px] text-fg-muted">{step.detail}</span>
                  </span>
                  <span
                    className={`shrink-0 text-[12px] font-medium ${
                      step.done
                        ? "text-success"
                        : step.required && !step.optional
                          ? "text-fg"
                          : "text-fg-muted"
                    }`}
                  >
                    {tag}
                  </span>
                </a>
              </li>
            );
          })}
        </ol>
      </header>

      {(canApplyTemplate && ctx.store.status === "draft") || sampleCount > 0 ? (
        <section aria-labelledby="paso-plantilla" className="space-y-3">
          <h2 id="paso-plantilla" className="text-base font-semibold">
            Plantilla por giro
          </h2>
          <SamplesNotice
            storeHandle={ctx.store.handle}
            count={sampleCount}
            canDelete={hasPermission(ctx, "products.delete")}
          />
          {canApplyTemplate && ctx.store.status === "draft" ? (
            <TemplateForm
              storeHandle={ctx.store.handle}
              revision={theme?.draft_revision ?? 0}
              templates={STORE_TEMPLATES.map(({ key, name, description, notice, colors }) => ({
                key,
                name,
                description,
                notice,
                colors: {
                  primary: colors.primary!,
                  accent: colors.accent!,
                  background: colors.background!,
                  foreground: colors.foreground!,
                },
              }))}
            />
          ) : null}
        </section>
      ) : null}

      {siblings.length > 0 ? (
        <section aria-labelledby="copiar-tienda" className="space-y-3">
          <h2 id="copiar-tienda" className="text-base font-semibold">
            Copiar de otra de tus tiendas
          </h2>
          <p className="text-sm text-fg-muted">
            Para abrir otra tienda del mismo giro sin empezar de cero. El diseño se copia aparte, en{" "}
            <Link
              href={`/admin/${ctx.store.handle}/apariencia?seccion=historial`}
              className="underline"
            >
              Apariencia → Historial
            </Link>
            .
          </p>
          <CopyStructureForm storeHandle={ctx.store.handle} stores={siblings} parts={copyParts} />
        </section>
      ) : null}

      {canEditProfile && store ? (
        <section aria-labelledby="paso-datos" className="space-y-3">
          <h2 id="paso-datos" className="text-base font-semibold">
            Datos de la tienda
          </h2>
          <ProfileForm
            storeHandle={ctx.store.handle}
            initial={{
              name: store.name,
              contact_email: store.contact_email ?? "",
              contact_phone: store.contact_phone ?? "",
              timezone: store.timezone,
            }}
            timezones={
              TIMEZONES.includes(store.timezone) ? TIMEZONES : [store.timezone, ...TIMEZONES]
            }
          />
        </section>
      ) : null}

      {canEditBranding ? (
        <section aria-labelledby="paso-logo" className="space-y-3">
          <h2 id="paso-logo" className="text-base font-semibold">
            Logo
          </h2>
          <LogoForm
            storeHandle={ctx.store.handle}
            storeName={ctx.store.name}
            current={currentLogo ? { id: currentLogo.id, url: currentLogo.url! } : null}
            revision={theme?.draft_revision ?? 0}
            candidates={logos.map(({ id, status, url }) => ({ id, status, url }))}
          />
        </section>
      ) : null}

      {canEditBranding ? (
        <section aria-labelledby="paso-marca" className="space-y-3">
          <h2 id="paso-marca" className="text-base font-semibold">
            Estilo, colores y botones
          </h2>
          <p className="text-sm text-fg-muted">
            Elige un estilo con un clic y ajústalo. Se publica junto con tu tienda; después lo
            cambias cuando quieras en Apariencia.
          </p>
          <BrandForm
            storeHandle={ctx.store.handle}
            storeName={ctx.store.name}
            settings={settings}
            revision={theme?.draft_revision ?? 0}
          />
        </section>
      ) : null}

      <section
        aria-labelledby="paso-pagos"
        className="space-y-3 rounded-md border border-border p-4"
      >
        <h2 id="paso-pagos" className="text-base font-semibold">
          Pagos
        </h2>
        <p className="text-sm text-fg-muted">
          {paymentsDone
            ? "Tu tienda ya tiene un método de pago activo."
            : "Activa al menos un método de pago para poder publicar."}{" "}
          Con transferencia, tú confirmas cada pago desde Pedidos.{" "}
          {canManagePayments ? (
            <>
              Para cobrar con tarjeta, conecta Mercado Pago o Stripe en{" "}
              <a className="underline" href={`/admin/${ctx.store.handle}/ajustes/pagos`}>
                Ajustes → Pagos
              </a>
              .
            </>
          ) : (
            "Los métodos de pago los activa quien administra la tienda."
          )}
        </p>
        {canManagePayments ? (
          <ManualPaymentForm
            storeHandle={ctx.store.handle}
            initial={{
              display_name:
                (manual?.display_name as string | undefined) ?? "Transferencia bancaria",
              instructions:
                (manual?.public_config as { instructions?: string } | undefined)?.instructions ??
                "",
              active: manual ? manual.status === "active" : true,
            }}
          />
        ) : (
          <p className="text-sm">Pide a un administrador de la tienda que configure los pagos.</p>
        )}
      </section>

      <section
        aria-labelledby="paso-publicar"
        className="space-y-3 rounded-md border border-border p-4"
      >
        <h2 id="paso-publicar" className="text-base font-semibold">
          Publicar
        </h2>
        {launched ? (
          <p className="text-sm">Tu tienda está publicada y los compradores ya pueden verla.</p>
        ) : (
          <>
            <p className="text-sm text-fg-muted">
              Mientras haya pendientes, la tienda queda en borrador y nadie puede comprar.
            </p>
            {issues.length > 0 ? (
              <ul
                className="list-disc space-y-1 pl-5 text-sm"
                aria-label="Pendientes para publicar"
              >
                {issues.map((issue) => (
                  <li key={issue.code}>
                    <a
                      className="underline"
                      href={issueHref(`/admin/${ctx.store.handle}`, issue.code)}
                    >
                      {issue.message}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm">Todo listo para publicar.</p>
            )}
            {canEditProfile ? (
              <LaunchButton storeHandle={ctx.store.handle} ready={issues.length === 0} />
            ) : null}
          </>
        )}
        {domain?.hostname && !launched ? (
          <a
            href={previewUrl(domain.hostname, ctx.store.id)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-block text-sm underline"
          >
            Ver vista previa de la tienda
          </a>
        ) : null}
      </section>

      {/* O10-03: solo con la tienda publicada y su dominio activo (enlace público real). */}
      {launched && domain?.hostname && domain.status === "active" ? (
        <ShareTools
          id="compartir-tienda"
          title="Comparte tu tienda"
          description="Envía el enlace por WhatsApp o imprime el código QR para tu mostrador, empaques o volantes. Abre tu tienda sin iniciar sesión."
          url={canonicalUrl({ primary_hostname: domain.hostname, handle: ctx.store.handle }, "/")}
          shareText={storeShareText(
            store?.name ?? ctx.store.name,
            canonicalUrl({ primary_hostname: domain.hostname, handle: ctx.store.handle }, "/"),
          )}
          fileBase={store?.name ?? ctx.store.handle}
        />
      ) : null}
    </section>
  );
}
