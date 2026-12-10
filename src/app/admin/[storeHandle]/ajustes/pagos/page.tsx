import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { hasPermission } from "@/server/auth/context";
import { getStoreContextForPage } from "@/server/auth/store-context-page";
import { callRpc } from "@/server/db/rpc";
import { mercadoPagoOAuth, mercadoPagoProvider, stripeProvider } from "@/server/payments/registry";
import { createSupabaseServerClient } from "@/server/supabase/server";

import { ManualPaymentForm } from "../../configuracion/launch-forms";
import type { StripeSettings } from "./actions";
import {
  ConnectMercadoPagoButton,
  ConnectOwnMercadoPagoButton,
  MercadoPagoToggle,
} from "./mercadopago-forms";
import type { MercadoPagoSettings } from "./mercadopago-actions";
import { ConnectStripeButton, StripeToggle } from "./stripe-forms";

export const metadata: Metadata = { title: "Pagos" };

type Props = {
  params: Promise<{ storeHandle: string }>;
  searchParams: Promise<{ stripe?: string; mp?: string }>;
};

/** Regreso de la autorización de Mercado Pago (ADR-041), con texto fijo por código. */
const MP_NOTICES: Record<string, { tone: "success" | "warning"; text: string }> = {
  conectado: {
    tone: "success",
    text: "Listo: tu cuenta de Mercado Pago quedó conectada. El dinero de tus ventas llega directo a ella.",
  },
  cancelado: {
    tone: "warning",
    text: "No se conectó: la autorización se canceló en Mercado Pago.",
  },
  not_mexico: { tone: "warning", text: "La cuenta de Mercado Pago debe ser de México." },
  mode_mismatch: {
    tone: "warning",
    text: "Esa cuenta es de prueba (o real) y esta plataforma necesita la otra. Usa la cuenta correcta.",
  },
  account_mismatch: {
    tone: "warning",
    text: "Mercado Pago respondió con otra cuenta. Inténtalo de nuevo.",
  },
  en_uso: { tone: "warning", text: "Esa cuenta de Mercado Pago ya está conectada a otra tienda." },
  error: {
    tone: "warning",
    text: "No pudimos conectar tu cuenta de Mercado Pago. Inténtalo de nuevo en unos minutos.",
  },
};

/** Avisos del retorno de Stripe (texto fijo: el parámetro nunca se muestra tal cual). */
const RETURN_NOTICES: Record<string, { tone: "success" | "warning"; text: string }> = {
  activo: { tone: "success", text: "Stripe confirmó tu cuenta: ya puedes cobrar con tarjeta." },
  pendiente: {
    tone: "warning",
    text: "Stripe aún revisa tu cuenta. Te avisaremos aquí cuando puedas cobrar con tarjeta.",
  },
  error: { tone: "warning", text: "No pudimos consultar a Stripe. Vuelve a intentarlo más tarde." },
};

const STATUS_LABELS: Record<string, string> = {
  active: "Activa: tus compradores pueden pagar con tarjeta.",
  pending: "Pendiente: completa el registro en Stripe para empezar a cobrar.",
  disabled: "Desactivada por la tienda.",
  error: "Con problemas: revisa tu cuenta en Stripe.",
};

export default async function PaymentsSettingsPage({ params, searchParams }: Props) {
  const { storeHandle } = await params;
  const ctx = await getStoreContextForPage(storeHandle);
  if (!hasPermission(ctx, "payments.manage")) notFound();
  const query = await searchParams;
  const notice = RETURN_NOTICES[query.stripe ?? ""] ?? MP_NOTICES[query.mp ?? ""];
  const supabase = await createSupabaseServerClient();
  const [settings, mp, { data: manual, error }] = await Promise.all([
    callRpc<StripeSettings>(supabase, "payments_get_stripe", { p_store_id: ctx.store.id }),
    callRpc<MercadoPagoSettings>(supabase, "payments_get_mercadopago", {
      p_store_id: ctx.store.id,
    }),
    supabase
      .from("payment_accounts")
      .select("display_name, status, public_config")
      .eq("store_id", ctx.store.id)
      .eq("provider", "manual")
      .order("created_at")
      .limit(1)
      .maybeSingle(),
  ]);
  if (error) throw error;
  const stripeAvailable = stripeProvider() !== null;
  const mpAvailable = mercadoPagoProvider() !== null;
  // ADR-041: con la aplicación OAuth, cada tienda conecta su propia cuenta.
  const mpOwnAccounts = mpAvailable && mercadoPagoOAuth() !== null;
  const mpAccount = mp.account;
  const account = settings.account;

  return (
    <section className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">Pagos</h1>
        <p className="text-sm text-fg-muted">
          El dinero de cada venta llega directo a tu cuenta: la plataforma nunca lo retiene.
        </p>
        <p className="text-sm">
          <Link
            href={`/admin/${ctx.store.handle}/ajustes/estado`}
            className="font-medium underline"
          >
            Estado de integraciones
          </Link>
        </p>
      </header>

      {notice ? (
        <p
          role="status"
          className={`rounded-md border p-3 text-sm ${notice.tone === "success" ? "border-success text-success" : "border-warning"}`}
        >
          {notice.text}
        </p>
      ) : null}

      <section
        aria-labelledby="pago-mercadopago"
        className="space-y-3 rounded-md border border-border p-4"
      >
        <h2 id="pago-mercadopago" className="text-base font-semibold">
          Mercado Pago
        </h2>
        <p className="text-sm text-fg-muted">
          Tus compradores pagan en Mercado Pago con los medios que tengas activos en tu cuenta. Un
          pedido solo se marca pagado cuando Mercado Pago lo confirma, nunca por regresar a la
          tienda.
        </p>
        {!mpAvailable ? (
          <p className="text-sm">
            Aún no está disponible: faltan las credenciales de Mercado Pago de la plataforma.
          </p>
        ) : mpAccount && mpAccount.status !== "disabled" ? (
          <>
            <p className="text-sm">
              Activa: tus compradores pueden pagar con Mercado Pago.
              {mpAccount.own_account ? " El dinero llega directo a tu cuenta." : ""}
              {mpAccount.mode === "test" ? " (modo de prueba: no se cobra dinero real)" : ""}
            </p>
            {mpOwnAccounts && !mpAccount.own_account ? (
              <div className="space-y-2 rounded-md border border-warning p-3 text-sm">
                <p>
                  Esta tienda cobra con la cuenta de la plataforma. Conecta tu propia cuenta para
                  recibir el dinero de tus ventas directo.
                </p>
                <ConnectOwnMercadoPagoButton storeHandle={ctx.store.handle} />
              </div>
            ) : null}
            <MercadoPagoToggle storeHandle={ctx.store.handle} enabled />
          </>
        ) : mpAccount ? (
          <>
            <p className="text-sm">Desactivada por la tienda.</p>
            <MercadoPagoToggle storeHandle={ctx.store.handle} enabled={false} />
          </>
        ) : mpOwnAccounts ? (
          <ConnectOwnMercadoPagoButton storeHandle={ctx.store.handle} />
        ) : (
          <ConnectMercadoPagoButton storeHandle={ctx.store.handle} />
        )}
      </section>

      <section
        aria-labelledby="pago-tarjeta"
        className="space-y-3 rounded-md border border-border p-4"
      >
        <h2 id="pago-tarjeta" className="text-base font-semibold">
          Tarjeta de crédito o débito (Stripe)
        </h2>
        {!stripeAvailable ? (
          <p className="text-sm text-fg-muted">
            El cobro con tarjeta aún no está disponible en esta plataforma.
          </p>
        ) : account ? (
          <>
            <p className="text-sm">
              {STATUS_LABELS[account.status] ?? account.status}
              {account.mode === "test" ? " (modo de prueba: no se cobra dinero real)" : ""}
            </p>
            {account.status === "pending" ? (
              <ConnectStripeButton
                storeHandle={ctx.store.handle}
                label="Continuar el registro en Stripe"
              />
            ) : null}
            {account.status !== "error" ? (
              <StripeToggle
                storeHandle={ctx.store.handle}
                enabled={account.status !== "disabled"}
              />
            ) : null}
          </>
        ) : (
          <>
            <p className="text-sm text-fg-muted">
              Crea o conecta tu cuenta de Stripe. Stripe te pedirá los datos de tu negocio y de la
              cuenta bancaria donde recibirás el dinero.
            </p>
            <ConnectStripeButton storeHandle={ctx.store.handle} label="Conectar con Stripe" />
          </>
        )}
      </section>

      <section
        aria-labelledby="pago-transferencia"
        className="space-y-3 rounded-md border border-border p-4"
      >
        <h2 id="pago-transferencia" className="text-base font-semibold">
          Transferencia o depósito
        </h2>
        <p className="text-sm text-fg-muted">
          Tú confirmas cada pago desde Pedidos cuando veas el dinero en tu cuenta.
        </p>
        <ManualPaymentForm
          storeHandle={ctx.store.handle}
          initial={{
            display_name: (manual?.display_name as string | undefined) ?? "Transferencia bancaria",
            instructions:
              (manual?.public_config as { instructions?: string } | undefined)?.instructions ?? "",
            active: manual ? manual.status === "active" : true,
          }}
        />
      </section>
    </section>
  );
}
