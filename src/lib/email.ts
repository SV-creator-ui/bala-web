/**
 * El. laiškų siuntimas per Gmail SMTP (nodemailer).
 * Siunčia: (1) patvirtinimą KLIENTUI, (2) pranešimą ADMINISTRATORIUI.
 * TIK serveriui. Jei nesukonfigūruota — tyliai praleidžiama.
 *
 * Aplinkos kintamieji (žr. .env.local.example):
 *   GMAIL_USER          – siuntėjo Gmail (pvz. bala.pramogos@gmail.com)
 *   GMAIL_APP_PASSWORD  – Google „App Password" (16 simbolių; reikia 2FA)
 *   ADMIN_NOTIFY_EMAIL  – kur siųsti pranešimus adminui (numatyta = GMAIL_USER)
 */
import nodemailer from "nodemailer";
import type { BookingRow } from "@/lib/supabase/server";
import { getPartyPackage, guestsKnown } from "@/lib/booking/packages";
import { getSchoolPackage } from "@/lib/booking/school";
import { formatEur } from "@/lib/booking/pricing";
import { generateInvitationPdfs } from "@/lib/booking/invitation-pdf";

function gmailUser(): string {
  return process.env.GMAIL_USER || "";
}
function gmailPass(): string {
  return (process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, ""); // App Password dažnai su tarpais
}
function adminEmail(): string {
  return process.env.ADMIN_NOTIFY_EMAIL || gmailUser();
}
function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://bala.lt").replace(/\/$/, "");
}

/** Ar el. paštas sukonfigūruotas. */
export function emailConfigured(): boolean {
  return !!(gmailUser() && gmailPass());
}

let cachedTransporter: nodemailer.Transporter | null = null;
function transporter(): nodemailer.Transporter {
  if (!cachedTransporter) {
    cachedTransporter = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: gmailUser(), pass: gmailPass() },
    });
  }
  return cachedTransporter;
}

/* Bendri pagalbininkai kitiems laiškų moduliams (pvz. dovanų kuponams). */
/** Bendras (cache'intas) nodemailer transporteris. */
export function getTransporter(): nodemailer.Transporter {
  return transporter();
}
/** Siuntėjo antraštė, pvz. "BALA VR" <...>. */
export function senderAddress(): string {
  return `"BALA VR" <${gmailUser()}>`;
}
/** Adreso pagalbininkai. */
export { adminEmail as adminNotifyAddress };

const MONTHS = ["sausio","vasario","kovo","balandžio","gegužės","birželio","liepos","rugpjūčio","rugsėjo","spalio","lapkričio","gruodžio"];
const WEEKDAYS = ["Sekmadienis","Pirmadienis","Antradienis","Trečiadienis","Ketvirtadienis","Penktadienis","Šeštadienis"];
/** B formatas: „Šeštadienis, rugsėjo 12" (be metų — patvirtinimo laiške data + metai matomi rezervacijos numeryje ir kontekste). */
function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${wd}, ${MONTHS[m - 1]} ${d}`;
}

function serviceName(b: BookingRow): string {
  if (b.type === "party") {
    const pkg = getPartyPackage(b.package_id ?? "");
    return pkg ? `${pkg.name} šventė` : "Gimtadienio šventė";
  }
  if (b.type === "game") return "VR veiksmo žaidimai";
  if (b.type === "school") {
    const sp = getSchoolPackage(b.package_id ?? "");
    return sp ? `Klasės ${sp.name.toLowerCase()}` : "Klasės šventė";
  }
  return "VR pabėgimo kambarys";
}

/* ------------------------- Šablonai ------------------------- */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
}

function row(k: string, v: string): string {
  return `<tr><td style="padding:6px 0;color:#6b7280;font-size:13px">${k}</td><td style="padding:6px 0;text-align:right;font-weight:600;color:#111827">${escapeHtml(v)}</td></tr>`;
}

function shell(title: string, inner: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#111827">
  <div style="max-width:520px;margin:0 auto;padding:24px">
    <div style="background:#111827;color:#fff;border-radius:14px 14px 0 0;padding:18px 22px;font-weight:700;font-size:18px;letter-spacing:.02em">BALA <span style="color:#4db8cc">VR</span></div>
    <div style="background:#fff;border-radius:0 0 14px 14px;padding:22px">
      <h1 style="margin:0 0 8px;font-size:20px">${title}</h1>
      ${inner}
    </div>
    <p style="text-align:center;color:#9ca3af;font-size:12px;margin:16px 0 0">BALA VR · Pajūrio g. 5B, Klaipėda · +370 684 26686</p>
  </div></body></html>`;
}

function customerHtml(b: BookingRow): string {
  const isParty = b.type === "party";
  const total = Number(b.total_eur), dep = Number(b.deposit_eur);
  const voucher = Number(b.voucher_discount_eur || 0);
  const onSite = Math.max(0, total - voucher - dep);
  const inner = `
    <p style="margin:0 0 16px;color:#374151">Ačiū! Jūsų rezervacija patvirtinta. Iki pasimatymo BALA VR${isParty ? " šventėje" : ""}!</p>
    <table style="width:100%;border-collapse:collapse">
      ${row("Paslauga", serviceName(b))}
      ${row("Data", fmtDate(b.date))}
      ${row(isParty ? "Pradžia" : "Laikas", b.time)}
      ${guestsKnown(b.type, b.players) ? row(isParty ? "Dalyviai" : "Žaidėjai", `${b.players} asm.`) : ""}
      ${voucher > 0 ? row("Dovanų kuponas", `−${formatEur(voucher)} €`) : ""}
      ${row(dep > 0 ? "Sumokėtas avansas" : "Apmokėta", dep > 0 ? `${formatEur(dep)} €` : "dovanų kuponu")}
      ${row("Likutis vietoje", `${formatEur(onSite)} €`)}
      ${row("Rezervacijos nr.", b.merchant_reference)}
    </table>
    <p style="margin:16px 0 0;color:#374151;font-size:14px">📍 Pajūrio g. 5B, Klaipėda${isParty ? " · atvykite ~15 min. anksčiau" : " · scenarijų pasirinksite atvykę"} · likutį sumokėsite vietoje.</p>
    ${isParty && b.invitation_type ? `<p style="margin:12px 0 0;color:#374151;font-size:14px">🎉 Prie šio laiško pridėtas <b>gimtadienio kvietimas</b> (PDF) — atsisiųskite ir išsiųskite ar išspausdinkite svečiams.</p>` : ""}
    <p style="margin:12px 0 0;font-size:13px"><a href="${siteUrl()}/taisykles" style="color:#0d9488">BALA VR taisyklės</a></p>`;
  return shell("Rezervacija patvirtinta!", inner);
}

function adminHtml(b: BookingRow): string {
  const isParty = b.type === "party";
  const total = Number(b.total_eur), dep = Number(b.deposit_eur);
  const inner = `
    <p style="margin:0 0 16px;color:#374151">Nauja apmokėta rezervacija.</p>
    <table style="width:100%;border-collapse:collapse">
      ${row("Paslauga", serviceName(b))}
      ${row("Data", fmtDate(b.date))}
      ${row(isParty ? "Pradžia" : "Laikas", b.time)}
      ${b.block_start && b.block_end ? row("Salė užimta", `${b.block_start}–${b.block_end}`) : ""}
      ${guestsKnown(b.type, b.players) ? row(isParty ? "Dalyviai" : "Žaidėjai", `${b.players} asm.`) : ""}
      ${row("Klientas", b.customer_name)}
      ${row("Telefonas", b.customer_phone)}
      ${row("El. paštas", b.customer_email)}
      ${b.note ? row("Pastaba", b.note) : ""}
      ${Number(b.voucher_discount_eur || 0) > 0 ? row("Dovanų kuponas", `−${formatEur(Number(b.voucher_discount_eur))} € (${b.voucher_code ?? ""})`) : ""}
      ${row("Suma / avansas", `${formatEur(total)} € / ${formatEur(dep)} €`)}
      ${row("Nr.", b.merchant_reference)}
    </table>`;
  return shell("Nauja rezervacija", inner);
}

/* ------------------------- Siuntimas ------------------------- */

/**
 * Išsiunčia patvirtinimą klientui ir pranešimą adminui. Klaidos — nefatališkos.
 * Jei `overrideCustomerEmail` nurodytas, laiškas eina į tą adresą (DB įraše
 * lieka nepakeistas) — naudojama, kai klientas įrašė neteisingą adresą.
 */
export async function sendBookingEmails(b: BookingRow, overrideCustomerEmail?: string): Promise<void> {
  if (!emailConfigured()) return;
  const customerTo = overrideCustomerEmail || b.customer_email;
  const from = `"BALA VR" <${gmailUser()}>`;
  const isParty = b.type === "party";

  // Gimtadienio kvietimai (4 dizainai, PDF) — prisegami kliento laiške, jei pasirinkta.
  let inviteAttachments: { filename: string; content: Buffer; contentType: string }[] = [];
  if (isParty && b.invitation_type) {
    try {
      const pdfs = await generateInvitationPdfs(b);
      inviteAttachments = pdfs.map((p) => ({
        filename: p.filename,
        content: Buffer.from(p.bytes),
        contentType: "application/pdf",
      }));
    } catch (e) {
      console.error("[email] kvietimų PDF klaida:", e);
    }
  }

  const results = await Promise.allSettled([
    transporter().sendMail({
      from,
      to: customerTo,
      subject: `Rezervacija patvirtinta — BALA VR (${fmtDate(b.date)} ${b.time})`,
      html: customerHtml(b),
      attachments: inviteAttachments.length ? inviteAttachments : undefined,
    }),
    transporter().sendMail({
      from,
      to: adminEmail(),
      replyTo: customerTo,
      subject: `Nauja rezervacija — ${fmtDate(b.date)} ${b.time} · ${isParty ? "gimtadienis" : "kambarys"}`,
      html: adminHtml(b),
    }),
  ]);

  // Žurnalas (matoma Vercel loguose) — kad būtų aišku, ar laiškai išsiuntė.
  const who = ["klientui " + customerTo, "adminui " + adminEmail()];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") {
      console.log(`[email] OK ${who[i]} messageId=${(r.value as { messageId?: string }).messageId}`);
    } else {
      const reason = r.reason instanceof Error ? r.reason.message : String(r.reason);
      console.error(`[email] KLAIDA ${who[i]}: ${reason}`);
    }
  });
}

/**
 * Persiunčia TIK gimtadienio kvietimo PDF (be pilno rezervacijos patvirtinimo).
 * Naudinga admin skydelyje, kai klientas prarado kvietimą arba pakeitė jubiliato
 * duomenis ir norima naujo dizaino. PDF regeneruojamas iš dabartinių DB reikšmių.
 * Grąžina true jei bent vienas PDF sugeneruotas ir laiškas priimtas SMTP.
 */
export async function sendInvitationOnly(
  b: BookingRow,
  overrideCustomerEmail?: string,
): Promise<{ ok: boolean; count: number; error?: string }> {
  if (!emailConfigured()) return { ok: false, count: 0, error: "El. paštas nesukonfigūruotas" };
  if (b.type !== "party" || !b.invitation_type) {
    return { ok: false, count: 0, error: "Ši rezervacija be gimtadienio kvietimo" };
  }
  const to = overrideCustomerEmail || b.customer_email;
  let pdfs: { filename: string; bytes: Uint8Array }[] = [];
  try {
    pdfs = await generateInvitationPdfs(b);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, count: 0, error: `PDF generavimas nepavyko: ${msg}` };
  }
  if (!pdfs.length) return { ok: false, count: 0, error: "Kvietimo PDF nesugeneruotas" };

  const attachments = pdfs.map((p) => ({
    filename: p.filename,
    content: Buffer.from(p.bytes),
    contentType: "application/pdf",
  }));

  const shell = (title: string, inner: string) => `<!doctype html><html><body style="margin:0;padding:24px;background:#0b0b12;color:#fff;font-family:Inter,Arial,sans-serif"><div style="max-width:560px;margin:0 auto;background:#141428;border:1px solid #2b2b45;border-radius:16px;padding:28px"><h1 style="margin:0 0 12px;font-size:22px;letter-spacing:.02em">${title}</h1>${inner}<p style="margin:20px 0 0;font-size:12px;color:#8f8fa8">— BALA VR</p></div></body></html>`;
  const inner = `<p style="margin:0 0 12px;color:#e6e6f0">🎉 Prisegame jūsų gimtadienio kvietimą (PDF). Atsisiųskite ir išsiųskite ar išspausdinkite svečiams.</p>${pdfs.length > 1 ? `<p style="margin:0;color:#8f8fa8;font-size:13px">Prisegta versijų: ${pdfs.length}.</p>` : ""}`;

  try {
    await transporter().sendMail({
      from: `"BALA VR" <${gmailUser()}>`,
      to,
      subject: `Gimtadienio kvietimas — BALA VR`,
      html: shell("Gimtadienio kvietimas", inner),
      attachments,
    });
    console.log(`[email] OK kvietimas ${to} (${pdfs.length} PDF)`);
    return { ok: true, count: pdfs.length };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[email] KLAIDA kvietimas ${to}: ${msg}`);
    return { ok: false, count: 0, error: msg };
  }
}
