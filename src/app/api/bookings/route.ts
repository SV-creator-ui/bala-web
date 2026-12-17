/**
 * POST /api/bookings
 * Sukuria "pending" rezervaciją (įprastą kambarį ARBA gimtadienio/šventės
 * paketą), inicijuoja Montonio avanso mokėjimą ir grąžina apmokėjimo nuorodą.
 *
 * SVARBU: kaina, avansas IR užimtas laiko langas skaičiuojami serveryje —
 * klientui atsiųstoms reikšmėms nepasitikime.
 */
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { isSlotAvailable } from "@/lib/booking/availability";
import { isBookingOverlap, isDiscountClaimConflict } from "@/lib/booking/conflict";
import { grandTotal, gamesPrice } from "@/lib/booking/pricing";
import { BOOKING, ADDONS, generateSlotsForDate, typeOpenMin, depositFor, maxOnlinePlayersFor, type BookingType } from "@/lib/booking/config";
import { getSchoolPackage, schoolTotal, SCHOOL_MIN_PLAYERS, SCHOOL_MAX_PLAYERS } from "@/lib/booking/school";
import { bookingWindowHHMM } from "@/lib/booking/window";
import {
  getPartyPackage,
  partyTotal,
  PARTY_EXTRAS,
  PARTY_GUESTS_UNSPECIFIED,
} from "@/lib/booking/packages";
import {
  validName,
  validPhone,
  validEmail,
  validFutureDate,
  validBookingType,
} from "@/lib/booking/validation";
import {
  validInvitationType,
  parseInvitationLangs,
  validCelebrantAge,
  type InvitationType,
} from "@/lib/booking/invitation";
import { createPayseraPayment, payseraConfigured, bookingTestMode } from "@/lib/paysera";
import { syncBookingCalendar } from "@/lib/booking/calendar-sync";
import { notifyBookingPaid } from "@/lib/booking/notify";
import { applyVoucherToBooking } from "@/lib/voucher/redeem";
import { validatePromoForBooking } from "@/lib/promo/redeem";
import { bookingCreateRateLimit, tooManyRequestsResponse } from "@/lib/rate-limit";
import { sanitizeAttribution } from "@/lib/attribution";
import { saveAttribution } from "@/lib/attribution-store";

export const dynamic = "force-dynamic";

function siteUrl(req: Request): string {
  const env = process.env.NEXT_PUBLIC_SITE_URL;
  if (env) return env.replace(/\/$/, "");
  return new URL(req.url).origin;
}

/** Į booking.note įrašom promo žymą kaip prefix'ą, kad admin matytų nuolaidą. */
function buildBookingNote(opts: {
  testMode: boolean; base: string | null;
  promoCode: string | null; promoDiscountEur: number;
}): string | null {
  const parts: string[] = [];
  if (opts.testMode) parts.push("[TEST]");
  if (opts.promoCode) parts.push(`[PROMO:${opts.promoCode}:-${opts.promoDiscountEur.toFixed(2)}€]`);
  if (opts.base) parts.push(opts.base);
  const joined = parts.join(" ").trim();
  return joined || null;
}

export async function POST(req: Request) {
  // Spam apsauga — FAIL-OPEN (per Upstash outage'ą klientai turi galėti rezervuoti).
  const rl = await bookingCreateRateLimit(req);
  if (!rl.allowed) return tooManyRequestsResponse(rl.retryAfter);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Netinkami duomenys" }, { status: 400 });
  }

  const type: BookingType = validBookingType(String(body.type)) ? (String(body.type) as BookingType) : "room";
  const date = String(body.date || "");
  const time = String(body.time || "");
  const players = Number(body.players);
  const rawAddons = Array.isArray(body.addons) ? (body.addons as unknown[]).map(String) : [];
  const packageId = body.packageId ? String(body.packageId) : null;
  const name = String(body.name || "");
  const phone = String(body.phone || "");
  const email = String(body.email || "");
  const note = body.note ? String(body.note).slice(0, 500) : null;

  // --- Bendra validacija ---
  const errors: string[] = [];
  if (!validFutureDate(date)) errors.push("data");
  else if (!generateSlotsForDate(date, type).includes(time)) errors.push("laikas");
  if (!validName(name)) errors.push("vardas");
  if (!validPhone(phone)) errors.push("telefonas");
  if (!validEmail(email)) errors.push("el. paštas");

  // --- Tipui specifinė validacija + kainos/priedų sanitizavimas ---
  let total: number;
  let addons: string[];

  // Gimtadienio kvietimas svečiams (tik "party"; nemokamas priedas)
  let invitationType: InvitationType | null = null;
  let invitationLang: string | null = null; // kelios kalbos, pvz. "lt,ru,en"
  let celebrantName: string | null = null;
  let celebrantAge: number | null = null;

  if (type === "party") {
    const pkg = getPartyPackage(packageId || "");
    if (!pkg) errors.push("kaina");
    const validExtraIds = PARTY_EXTRAS.map((e) => e.id);
    addons = rawAddons.filter((id) => validExtraIds.includes(id));
    // Svečių skaičius neprivalomas: nenurodytas = PARTY_GUESTS_UNSPECIFIED.
    if (pkg && players !== PARTY_GUESTS_UNSPECIFIED && (!Number.isInteger(players) || players < 1 || players > pkg.maxPlayers)) {
      errors.push("žaidėjai");
    }

    // Kvietimas (neprivalomas)
    if (validInvitationType(body.invitationType)) {
      invitationType = body.invitationType;
      const langsIn = parseInvitationLangs(body.invitationLangs ?? body.invitationLang);
      invitationLang = (langsIn.length ? langsIn : ["lt"]).join(",");
      if (invitationType === "personalized") {
        celebrantName = body.celebrantName ? String(body.celebrantName).trim().slice(0, 40) : null;
        const ageNum = Number(body.celebrantAge);
        celebrantAge = validCelebrantAge(ageNum) ? ageNum : null;
        if (!celebrantName || celebrantAge === null) errors.push("kvietimo duomenys");
      }
    }

    // Kam švenčiama (neprivaloma, ir be kvietimo) — naudojama vėlesniems priminimams.
    if (celebrantName === null && body.celebrantName) {
      const nameIn = String(body.celebrantName).trim().slice(0, 40);
      const ageIn = Number(body.celebrantAge);
      if (nameIn && validCelebrantAge(ageIn)) {
        celebrantName = nameIn;
        celebrantAge = ageIn;
      }
    }

    if (errors.length) {
      return NextResponse.json({ error: "Netinkami laukai: " + errors.join(", ") }, { status: 400 });
    }
    total = partyTotal(pkg!, date, addons);
  } else if (type === "school") {
    // Mokyklos (klasės) šventė — 2 arba 2,5 val., kaina pagal mokinių skaičių
    // su minimalia suma. Priedų, kuponų ir promo kodų nėra.
    const schoolPkg = getSchoolPackage(packageId || "");
    if (!schoolPkg) errors.push("trukmė");
    addons = [];
    if (!Number.isInteger(players) || players < SCHOOL_MIN_PLAYERS || players > SCHOOL_MAX_PLAYERS) {
      errors.push("mokinių skaičius");
    }
    if (errors.length) {
      return NextResponse.json({ error: "Netinkami laukai: " + errors.join(", ") }, { status: 400 });
    }
    total = schoolTotal(schoolPkg!, players);
  } else if (type === "game") {
    // Komandiniai VR žaidimai — be priedų, sava kainodara.
    // Internetu rezervuojama 2–maxPlayers (10) — visa fizinė talpa, komanda gali
    // žaisti visa. Kambariams (žr. else) — riba maxOnlinePlayers, didesnės grupės
    // per telefoną.
    addons = [];
    if (!Number.isInteger(players) || players < BOOKING.minPlayers || players > BOOKING.maxPlayers) {
      errors.push("žaidėjai");
    }
    if (errors.length) {
      return NextResponse.json({ error: "Netinkami laukai: " + errors.join(", ") }, { status: 400 });
    }
    total = gamesPrice(players);
  } else {
    const validAddonIds = ADDONS.map((a) => a.id);
    addons = rawAddons.filter((id) => validAddonIds.includes(id));
    // Šiandienai internetu 2–maxOnlinePlayers (6); 7–10 žaidėjų — tik nuo kitos dienos.
    if (!Number.isInteger(players) || players < BOOKING.minPlayers || players > BOOKING.maxPlayers) {
      errors.push("žaidėjai");
    } else if (players > maxOnlinePlayersFor("room", date)) {
      return NextResponse.json(
        { error: `${BOOKING.maxOnlinePlayers + 1}–${BOOKING.maxPlayers} žaidėjų grupę internetu galima rezervuoti nuo rytojaus. Šiandienai skambinkite telefonu.` },
        { status: 400 },
      );
    }
    if (errors.length) {
      return NextResponse.json({ error: "Netinkami laukai: " + errors.join(", ") }, { status: 400 });
    }
    total = grandTotal(players, addons);
  }

  // --- Promo kodas (neprivalomas) ---
  // Nuolaida taikoma VISAI sumai prieš avanso skaičiavimą.
  // Griežta validacija: kodas turi būti išduotas šiam email, tinkamas šio tipo paslaugai,
  // galiojantis, nepanaudotas, o lojalumo kodui — kad būtų ≥3-ias vizitas.
  const promoCodeRaw = body.promoCode && type !== "school" ? String(body.promoCode).trim().toUpperCase() : "";
  let promoCode: string | null = null;
  let promoDiscountEur = 0;
  let effectiveTotal = total;
  if (promoCodeRaw && type !== "school") {
    const pv = await validatePromoForBooking({
      code: promoCodeRaw,
      email: email.trim(),
      type,
      total,
      hasVoucher: !!(body.voucherCode && String(body.voucherCode).trim()),
    });
    if (!pv.ok) return NextResponse.json({ error: pv.error }, { status: 400 });
    promoCode = pv.promo.code;
    promoDiscountEur = pv.discount;
    effectiveTotal = Math.max(0, total - promoDiscountEur);
  }

  const deposit = depositFor(type);

  // Su promo nuolaida — avansas neviršija naujo total'o.
  let onlineDue = Math.min(deposit, effectiveTotal);

  // --- Dovanų kuponas (neprivalomas, nesikaupia su promo) ---
  const voucherCodeRaw = body.voucherCode && type !== "school" ? String(body.voucherCode) : "";
  let voucherCode: string | null = null;
  let voucherDiscount = 0;
  if (voucherCodeRaw.trim() && !promoCode) {
    const app = await applyVoucherToBooking(voucherCodeRaw, total, deposit);
    if (!app) {
      return NextResponse.json({ error: "Dovanų kuponas negalioja arba jau panaudotas." }, { status: 400 });
    }
    voucherCode = app.voucher.code;
    voucherDiscount = app.discount;
    onlineDue = app.onlineDue;
  }

  // --- Ar galime priimti rezervaciją? ---
  const paymentReady = payseraConfigured();
  const testMode = bookingTestMode();
  if (!paymentReady && !testMode) {
    return NextResponse.json(
      { error: "Mokėjimai laikinai nesukonfigūruoti. Susisiekite su mumis telefonu." },
      { status: 503 },
    );
  }

  try {
    // --- Ar laikas dar laisvas šiam langui? (bendras grafikas) ---
    if (!(await isSlotAvailable(date, time, { type, packageId, addons }))) {
      return NextResponse.json(
        { error: "Deja, šis laikas ką tik užimtas. Pasirinkite kitą." },
        { status: 409 },
      );
    }

    const { blockStart, blockEnd } = bookingWindowHHMM(type, time, packageId, addons, typeOpenMin(date, type));
    const merchantReference = `BALA-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const supabase = getSupabaseAdmin();

    // Iškart „paid" be mokėjimo: testavimo režimu ARBA kai kuponas padengia
    // visą online mokėtiną dalį (onlineDue <= 0).
    const immediatePaid = !paymentReady || onlineDue <= 0;

    const { data: inserted, error: insErr } = await supabase
      .rpc("create_booking_guarded", { p_booking: {
        type,
        package_id: type === "party" || type === "school" ? packageId : null,
        date,
        time,
        block_start: blockStart,
        block_end: blockEnd,
        players,
        addons,
        customer_name: name.trim(),
        customer_phone: phone.trim(),
        customer_email: email.trim(),
        note: buildBookingNote({ testMode, base: note, promoCode, promoDiscountEur }),
        // DB pakartoja nuolaidos validaciją, atominiu būdu rezervuoja jos
        // panaudojimą ir grąžina galutines mokėjimo sumas.
        base_total_eur: total,
        base_deposit_eur: deposit,
        total_eur: effectiveTotal, // suderinamumui migracijos diegimo metu
        deposit_eur: onlineDue,
        status: immediatePaid ? "paid" : "pending",
        merchant_reference: merchantReference,
        voucher_code: voucherCode,
        voucher_discount_eur: voucherDiscount,
        promo_code: promoCode,
        promo_discount_eur: promoDiscountEur,
        invitation_type: invitationType,
        invitation_lang: invitationLang,
        celebrant_name: celebrantName,
        celebrant_age: celebrantAge,
      } })
      .single<{
        id: string;
        total_eur: number;
        deposit_eur: number;
        voucher_discount_eur: number;
        promo_discount_eur: number;
      }>();

    if (insErr) throw insErr;
    await saveAttribution("bookings", inserted.id, sanitizeAttribution(body.attribution, req));

    // Gimtadienių paketai turi savo dizaino patvirtinimo puslapį.
    const confirmPath = type === "party"
      ? "/gimtadieniai/rezervacija/patvirtinta"
      : type === "school"
      ? "/mokykloms/kaledos/patvirtinta"
      : type === "game"
      ? "/komandiniai-vr-zaidimai/rezervacija/patvirtinta"
      : "/rezervacija/patvirtinta";

    // --- Iškart apmokėta (test režimas arba kuponas padengė avansą) ---
    if (immediatePaid) {
      await syncBookingCalendar(inserted.id); // į Google Calendar (jei sukonfigūruota)
      await notifyBookingPaid(inserted.id); // patvirtinimo laiškai (jei sukonfigūruota)
      const testSuffix = !paymentReady ? "&test=1" : "";
      return NextResponse.json({
        paymentUrl: `${confirmPath}?ref=${encodeURIComponent(merchantReference)}${testSuffix}`,
        merchantReference,
        ...(!paymentReady ? { test: true } : {}),
      });
    }

    // --- Paysera mokėjimas (avansas, po kupono jei buvo) ---
    const base = siteUrl(req);
    const label = type === "party"
      ? `BALA VR gimtadienio šventės avansas — ${date} ${time}`
      : type === "school"
      ? `BALA VR klasės šventės avansas — ${date} ${time}`
      : type === "game"
      ? `BALA VR veiksmo žaidimų avansas — ${date} ${time}`
      : `BALA VR pabėgimo kambario avansas — ${date} ${time}`;
    const pay = await createPayseraPayment({
      merchantReference,
      amount: Number(inserted.deposit_eur),
      acceptUrl: `${base}${confirmPath}?ref=${encodeURIComponent(merchantReference)}`,
      cancelUrl: `${base}${confirmPath}?ref=${encodeURIComponent(merchantReference)}&cancel=1`,
      callbackUrl: `${base}/api/paysera/callback`,
      description: label,
      email: email.trim(),
    });
    // Paysera order id saugom montonio_uuid stulpelyje (perpanaudotas).
    await supabase.from("bookings").update({ montonio_uuid: pay.orderId }).eq("id", inserted.id);

    return NextResponse.json({ paymentUrl: pay.paymentUrl, merchantReference });
  } catch (e) {
    if (isDiscountClaimConflict(e)) {
      return NextResponse.json(
        { error: "Dovanų kuponas arba promo kodas nebegalioja, jau panaudotas arba rezervuotas." },
        { status: 400 },
      );
    }
    if (isBookingOverlap(e)) {
      return NextResponse.json(
        { error: "Deja, šis laikas ką tik užimtas. Pasirinkite kitą." },
        { status: 409 },
      );
    }
    console.error("booking error:", e);
    return NextResponse.json(
      { error: "Nepavyko sukurti rezervacijos. Bandykite dar kartą." },
      { status: 500 },
    );
  }
}
