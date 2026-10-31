/**
 * Admin duomenų sluoksnis. Jei Supabase sukonfigūruota — dirba su DB.
 * Jei ne — DEMO režimas su pavyzdiniais duomenimis atmintyje (kad skydelį
 * būtų galima iškart pamatyti ir išbandyti be DB).
 */
import { getSupabaseAdmin, type BookingRow } from "@/lib/supabase/server";
import { activeInterval, bookingWindowHHMM, conflictsWithGap, type TypedInterval } from "@/lib/booking/window";
import { dayHours, typeOpenMin, type BookingType } from "@/lib/booking/config";
import { syncBookingCalendar } from "@/lib/booking/calendar-sync";
import { notifyBookingPaid } from "@/lib/booking/notify";
import { settleBookingVoucher } from "@/lib/voucher/redeem";
import { dbConfigured } from "./auth";

/** Konflikto klaida — mestama, kai patvirtinimas paid dubliuotų jau esantį apmokėtą laiką. */
export class BookingConflictError extends Error {
  constructor(public conflicting: Pick<BookingRow, "id" | "date" | "time" | "customer_name" | "merchant_reference">) {
    super("BOOKING_CONFLICT");
    this.name = "BookingConflictError";
  }
}

function toBookingType(t: string | null | undefined): BookingType {
  return t === "party" ? "party" : t === "game" ? "game" : t === "school" ? "school" : "room";
}

function toTypedInterval(b: Pick<BookingRow, "type" | "time" | "package_id" | "addons">): TypedInterval {
  const type = toBookingType(b.type);
  const addons = Array.isArray(b.addons) ? (b.addons as unknown[]).map(String) : [];
  return { ...activeInterval(type, b.time, b.package_id ?? null, addons), type };
}

export type Blackout = { id: string; date: string; time: string | null; reason: string | null };
export type BookingStatus = BookingRow["status"];

export type BookingsFilter = {
  from?: string; // YYYY-MM-DD
  to?: string;
  status?: BookingStatus | "all";
};

/* ============ DEMO DUOMENYS (atmintyje) ============ */
function iso(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

let demoBookings: BookingRow[] = [
  mkBooking("Jonas Petraitis", "+370 612 34567", "jonas@pastas.lt", iso(0), "16:30", 4, "paid", 80, 30),
  mkBooking("Rūta Kazlauskė", "+370 655 11223", "ruta@gmail.com", iso(0), "18:00", 2, "paid", 50, 30, "Gimtadienis"),
  mkBooking("Tomas Butkus", "+370 600 99887", "tomas@pastas.lt", iso(1), "13:30", 6, "pending", 120, 30),
  mkParty("Greta Norvilaitė", "+370 611 22334", "greta@pastas.lt", iso(2), "13:00", "maksi", 11, "paid", 219, 50, "Vaiko gimtadienis"),
  mkParty("Mindaugas Šarka", "+370 622 55667", "m.sarka@pastas.lt", iso(3), "15:30", "gold", 14, "paid", 359, 50, "Įmonės renginys"),
  mkBooking("Aistė Jankauskaitė", "+370 633 44556", "aiste@pastas.lt", iso(-2), "12:00", 2, "cancelled", 50, 30),
];
let demoBlackouts: Blackout[] = [
  { id: "bo-1", date: iso(4), time: null, reason: "Privatus renginys" },
];

function mkBooking(
  name: string, phone: string, email: string, date: string, time: string,
  players: number, status: BookingStatus, total: number, deposit: number, note: string | null = null,
): BookingRow {
  const w = bookingWindowHHMM("room", time);
  return {
    id: "demo-" + Math.random().toString(36).slice(2, 9),
    created_at: new Date().toISOString(),
    type: "room", package_id: null,
    date, time, block_start: w.blockStart, block_end: w.blockEnd,
    players, addons: [],
    customer_name: name, customer_phone: phone, customer_email: email, note,
    total_eur: total, deposit_eur: deposit, status,
    montonio_uuid: null, merchant_reference: "BALA-DEMO-" + Math.random().toString(36).slice(2, 6).toUpperCase(),
    gcal_event_id: null,
    emails_sent_at: null,
    email_send_claimed_at: null,
    voucher_code: null,
    voucher_discount_eur: 0,
    promo_code: null,
    promo_discount_eur: 0,
    invitation_type: null,
    invitation_lang: null,
    celebrant_name: null,
    celebrant_age: null,
  };
}

function mkParty(
  name: string, phone: string, email: string, date: string, time: string,
  packageId: string, players: number, status: BookingStatus, total: number, deposit: number, note: string | null = null,
): BookingRow {
  const w = bookingWindowHHMM("party", time, packageId, [], dayHours(date).openMin);
  return {
    id: "demo-" + Math.random().toString(36).slice(2, 9),
    created_at: new Date().toISOString(),
    type: "party", package_id: packageId,
    date, time, block_start: w.blockStart, block_end: w.blockEnd,
    players, addons: [],
    customer_name: name, customer_phone: phone, customer_email: email, note,
    total_eur: total, deposit_eur: deposit, status,
    montonio_uuid: null, merchant_reference: "BALA-DEMO-" + Math.random().toString(36).slice(2, 6).toUpperCase(),
    gcal_event_id: null,
    emails_sent_at: null,
    email_send_claimed_at: null,
    voucher_code: null,
    voucher_discount_eur: 0,
    promo_code: null,
    promo_discount_eur: 0,
    invitation_type: null,
    invitation_lang: null,
    celebrant_name: null,
    celebrant_age: null,
  };
}

/* ============ VIEŠOS FUNKCIJOS ============ */

/**
 * Pažymi „pending" eilutes, senesnes nei BOOKING.pendingHoldMin, kaip „expired".
 * Idempotentiška, saugu kviesti pakartotinai. Užkerta kelią dubliams: kai
 * klientas paliko Paysera'ą ir po valandos vėl rezervavo tą patį laiką (ir
 * apmokėjo), sena pending eilutė nebeatrodo kaip „laukianti" — jos admin
 * atsitiktinai nepatvirtins į paid.
 */
export async function expireStalePendings(): Promise<void> {
  if (!dbConfigured()) return;
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.rpc("expire_pending_bookings");
  if (error) throw error;
}

export async function listBookings(filter: BookingsFilter = {}): Promise<BookingRow[]> {
  if (!dbConfigured()) {
    return demoBookings
      .filter((b) => (filter.from ? b.date >= filter.from : true))
      .filter((b) => (filter.to ? b.date <= filter.to : true))
      .filter((b) => (filter.status && filter.status !== "all" ? b.status === filter.status : true))
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  }
  await expireStalePendings();
  const supabase = getSupabaseAdmin();
  let q = supabase.from("bookings").select("*");
  if (filter.from) q = q.gte("date", filter.from);
  if (filter.to) q = q.lte("date", filter.to);
  if (filter.status && filter.status !== "all") q = q.eq("status", filter.status);
  const { data, error } = await q.order("date").order("time");
  if (error) throw error;
  return (data ?? []) as BookingRow[];
}

/**
 * Ar egzistuoja KITA apmokėta rezervacija, dengiančio dato/laiko langą su duota?
 * Grąžina konfliktuojančią eilutę arba null. Naudojama prieš patvirtinant
 * pending → paid, kad admin negalėtų sukurti dviejų paid tam pačiam laiko langui.
 */
export async function findConflictingPaidBooking(target: BookingRow): Promise<BookingRow | null> {
  if (!dbConfigured()) return null;
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("bookings")
    .select("*")
    .eq("date", target.date)
    .eq("status", "paid")
    .neq("id", target.id);
  if (error) return null;
  const mine = toTypedInterval(target);
  for (const row of (data ?? []) as BookingRow[]) {
    if (conflictsWithGap(mine, toTypedInterval(row))) return row;
  }
  return null;
}

export async function updateBookingStatus(id: string, status: BookingStatus): Promise<void> {
  if (!dbConfigured()) {
    demoBookings = demoBookings.map((b) => (b.id === id ? { ...b, status } : b));
    return;
  }
  // Prieš patvirtinant paid — įsitikinam, kad nėra kito paid įrašo, dengiančio tą patį laiko langą.
  // Kitaip admin per klaidą sukurtų dublį (dažniausias scenarijus: klientas paliko
  // Paysera'ą, vėliau rezervavo naujai ir apmokėjo — sena pending vis dar sąraše).
  if (status === "paid") {
    const target = await getBooking(id);
    if (target && target.status !== "paid") {
      const clash = await findConflictingPaidBooking(target);
      if (clash) throw new BookingConflictError(clash);
    }
  }
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("bookings").update({ status }).eq("id", id);
  if (error) throw error;
  await syncBookingCalendar(id); // paid -> sukurti/atnaujinti; cancelled -> ištrinti
  if (status === "paid") {
    const booking = await getBooking(id);
    if (booking) await settleBookingVoucher(booking); // nurašom dovanų kuponą (jei buvo)
    await notifyBookingPaid(id); // patvirtinimo laiškai (vieną kartą)
  }
}

export async function getBooking(id: string): Promise<BookingRow | null> {
  if (!dbConfigured()) {
    return demoBookings.find((b) => b.id === id) ?? null;
  }
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.from("bookings").select("*").eq("id", id).single();
  if (error) return null;
  return data as BookingRow;
}

/**
 * Perkelia rezervaciją į kitą laiką ir PERSKAIČIUOJA užimtą langą pagal
 * rezervacijos tipą/paketą (kad grafikas liktų teisingas).
 */
export async function rescheduleBooking(id: string, date: string, time: string): Promise<void> {
  const existing = await getBooking(id);
  const type = toBookingType(existing?.type);
  const addons = Array.isArray(existing?.addons) ? existing!.addons : [];
  const w = bookingWindowHHMM(type, time, existing?.package_id ?? null, addons, typeOpenMin(date, type));

  if (!dbConfigured()) {
    demoBookings = demoBookings.map((b) =>
      b.id === id ? { ...b, date, time, block_start: w.blockStart, block_end: w.blockEnd } : b,
    );
    return;
  }
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from("bookings")
    .update({ date, time, block_start: w.blockStart, block_end: w.blockEnd })
    .eq("id", id);
  if (error) throw error;
  await syncBookingCalendar(id); // atnaujinti kalendoriaus įvykio laiką
}

export async function listBlackouts(): Promise<Blackout[]> {
  if (!dbConfigured()) {
    return [...demoBlackouts].sort((a, b) => a.date.localeCompare(b.date));
  }
  const supabase = getSupabaseAdmin();
  // Filtruojame sistemos sentinel eilutes (žr. lib/booking/reminder.ts): priminimų
  // šablonas ir „siųsta" žymos saugomos su sentinel date < 2000-01-01, kad admin
  // sąraše šitų techninių įrašų klientas nematytų.
  const { data, error } = await supabase
    .from("blackouts")
    .select("*")
    .gte("date", "2000-01-01")
    .order("date");
  if (error) throw error;
  return (data ?? []) as Blackout[];
}

export async function addBlackout(date: string, time: string | null, reason: string | null): Promise<void> {
  if (!dbConfigured()) {
    demoBlackouts.push({ id: "bo-" + Math.random().toString(36).slice(2, 8), date, time, reason });
    return;
  }
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("blackouts").insert({ date, time, reason });
  if (error) throw error;
}

export async function removeBlackout(id: string): Promise<void> {
  if (!dbConfigured()) {
    demoBlackouts = demoBlackouts.filter((b) => b.id !== id);
    return;
  }
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("blackouts").delete().eq("id", id);
  if (error) throw error;
}
