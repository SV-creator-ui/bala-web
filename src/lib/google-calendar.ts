/**
 * Google Calendar integracija — RAŠYMAS į verslo kalendorių (service account).
 * Apmokėta rezervacija tampa įvykiu; perkėlimas/atšaukimas jį atnaujina/ištrina.
 *
 * TIK serveriui. Autentifikacija: service account JWT (RS256) -> OAuth2 access
 * token -> Google Calendar REST API. Naudojame `jose` (be sunkios googleapis).
 *
 * Reikalingi aplinkos kintamieji (žr. .env.local.example):
 *   GOOGLE_CALENDAR_ID   – kalendoriaus ID (dažnai el. paštas), su kuriuo
 *                          pasidalinta su service account (teisė „Keisti įvykius")
 *   GOOGLE_SA_EMAIL      – service account el. paštas
 *   GOOGLE_SA_PRIVATE_KEY– service account privatus raktas (PEM, PKCS8)
 */
import { SignJWT, importPKCS8 } from "jose";
import type { BookingRow } from "@/lib/supabase/server";
import { getPartyPackage, PARTY_EXTRAS, guestsKnown } from "@/lib/booking/packages";
import { ADDONS, toHHMM } from "@/lib/booking/config";
import { activityEndMin } from "@/lib/booking/window";
import { formatEur } from "@/lib/booking/pricing";

const TIME_ZONE = "Europe/Vilnius";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/calendar.events";

function calendarId(): string {
  return process.env.GOOGLE_CALENDAR_ID || "";
}
function saEmail(): string {
  return process.env.GOOGLE_SA_EMAIL || "";
}
function saPrivateKey(): string {
  // .env laiko su literaliais \n — paverčiame tikrais eilučių pabaigos ženklais.
  return (process.env.GOOGLE_SA_PRIVATE_KEY || "").replace(/\\n/g, "\n");
}

/** Ar Google Calendar sukonfigūruotas (galima rašyti įvykius). */
export function googleCalendarConfigured(): boolean {
  return !!(calendarId() && saEmail() && saPrivateKey());
}

/* ------------------------- OAuth2 access token ------------------------- */
let cachedToken: { token: string; exp: number } | null = null;

async function getAccessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp - 60 > now) return cachedToken.token;

  const key = await importPKCS8(saPrivateKey(), "RS256");
  const assertion = await new SignJWT({ scope: SCOPE })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(saEmail())
    .setSubject(saEmail())
    .setAudience(TOKEN_URL)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!res.ok) {
    throw new Error(`Google token klaida (${res.status}): ${await res.text().catch(() => "")}`);
  }
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = { token: data.access_token, exp: now + data.expires_in };
  return data.access_token;
}

/* ------------------------- Įvykio turinys ------------------------- */
function pad(hhmm: string): string {
  return hhmm.length === 5 ? `${hhmm}:00` : hhmm; // "17:30" -> "17:30:00"
}

function eventBody(b: BookingRow) {
  // Kalendoriaus įvykis atspindi realią seanso pradžią (`b.time`), o ne salės
  // paruošimo pradžią (`b.block_start`). Pabaigai naudojam salės atlaisvinimo
  // laiką (`b.block_end`), nes tai realus laikas, kai salė vėl laisva.
  // IŠIMTIS — mokyklos šventė: įvykis baigiasi TIKRU šventės pabaigos laiku
  // (be 60 min. laisvo laiko po jos); salės užimtumas rodomas aprašyme.
  // Grafikui tai įtakos neturi — savi įvykiai availability skaičiavime ignoruojami.
  const start = b.time;
  const end =
    b.type === "school"
      ? toHHMM(activityEndMin("school", b.time, b.package_id))
      : b.block_end ?? b.time;
  const isParty = b.type === "party";
  const pkg = isParty ? getPartyPackage(b.package_id ?? "") : undefined;

  const isGame = b.type === "game";
  // Gimtadienio pavadinime pirmiausia rodom jubiliatą (jei žinomas iš kvietimo)
  // — kad kalendoriuje iš karto matytųsi, kieno šventė ir kiek jam metų.
  const celebrantLabel =
    isParty && b.celebrant_name
      ? ` ${b.celebrant_name}${b.celebrant_age ? ` (${b.celebrant_age} m.)` : ""}`
      : "";
  const guestsSuffix = guestsKnown(b.type, b.players) ? ` (${b.players} asm.)` : "";
  const summary = isParty
    ? `🎂 Gimtadienis${celebrantLabel} — ${b.customer_name}${pkg ? ` · ${pkg.name}` : ""}${guestsSuffix}`
    : isGame
    ? `🎮 VR veiksmo žaidimai — ${b.customer_name} (${b.players} asm.)`
    : b.type === "school"
    ? `🎄 Klasės šventė ${b.package_id === "school_25h" ? "2,5" : "2"} val. — ${b.customer_name} (${b.players} mok.)`
    : `🥽 VR kambarys — ${b.customer_name} (${b.players} asm.)`;

  // Jei salės paruošimo laikas skiriasi nuo seanso pradžios — parodom tai
  // aprašyme, kad būtų aišku, kada personalas turi pradėti ruoštis.
  const setupNote =
    b.type === "school"
      ? `Šventė: ${start}–${end}. Salė užimta: ${b.block_start ?? start}–${b.block_end ?? end} (60 min. prieš ir po šventės laisva)`
      : b.block_start && b.block_start !== b.time
      ? `Salė užimta: ${b.block_start}–${b.block_end ?? b.time} (paruošimas ${b.block_start})`
      : null;

  // Jubiliato eilutė aprašyme — kad būtų aišku, kieno gimtadienis (net jei
  // pavadinime jau matoma) ir amžius. Rodom tik jei bent vardas žinomas.
  const celebrantLine =
    isParty && b.celebrant_name
      ? `Jubiliatas: ${b.celebrant_name}${b.celebrant_age ? ` — ${b.celebrant_age} m.` : ""}`
      : null;

  // Priedai / papildomos paslaugos (popkornas, papildomas laikas, VR MAX ir kt.)
  const addonIds: string[] = Array.isArray(b.addons) ? b.addons : [];
  const addonNames = isParty
    ? PARTY_EXTRAS.filter((e) => addonIds.includes(e.id)).map((e) => e.name)
    : ADDONS.filter((a) => addonIds.includes(a.id)).map((a) => a.name);
  const addonsLine = addonNames.length ? `Priedai: ${addonNames.join(", ")}` : null;

  const lines = [
    isParty
      ? `Šventė: ${pkg ? pkg.name : "gimtadienis"}`
      : isGame
      ? "VR veiksmo žaidimai"
      : b.type === "school"
      ? "Klasės šventė"
      : "VR pabėgimo kambarys",
    celebrantLine,
    `Klientas: ${b.customer_name}`,
    `Tel.: ${b.customer_phone}`,
    `El. paštas: ${b.customer_email}`,
    guestsKnown(b.type, b.players) ? `Dalyviai: ${b.players}` : null,
    addonsLine,
    `Suma: ${formatEur(Number(b.total_eur))} € (avansas ${formatEur(Number(b.deposit_eur))} €)`,
    setupNote,
    b.note ? `Pastaba: ${b.note}` : null,
    `Nr.: ${b.merchant_reference}`,
  ].filter(Boolean);

  // Visos rezervacijos — geltona (Banana, colorId 5). Vienoda spalva visiems tipams,
  // tipą greitai atskiria emoji summary pradžioje (🥽/🎮/🎂).
  const colorId = "5";

  return {
    summary,
    description: lines.join("\n"),
    location: "BALA VR, Pajūrio g. 5B, Klaipėda",
    colorId,
    start: { dateTime: `${b.date}T${pad(start)}`, timeZone: TIME_ZONE },
    end: { dateTime: `${b.date}T${pad(end)}`, timeZone: TIME_ZONE },
  };
}

/* ------------------------- Viešos operacijos ------------------------- */

/**
 * Deterministinas Google Calendar event ID iš booking UUID.
 * Google reikalavimai (events.insert): base32hex charset (0-9, a-v), 5–1024 chars.
 * Supabase UUID'as naudoja tik 0-9 a-f (subset iš a-v) — validus.
 * Naudojam kaip idempotency raktą: pakartotinis POST tuo pačiu ID → 409 Conflict.
 */
function bookingEventId(b: BookingRow): string {
  return b.id.replace(/-/g, "");
}

/** Bandom „resurrect" cancelled event'ą per PATCH { status: "confirmed", ...body }. */
async function tryRestoreCancelled(
  token: string,
  base: string,
  eventId: string,
  b: BookingRow,
): Promise<boolean> {
  const res = await fetch(`${base}/${encodeURIComponent(eventId)}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...eventBody(b), status: "confirmed" }),
  });
  return res.ok;
}

/**
 * Apdoroja 409 Conflict iš POST'o su deterministic ID.
 * GET'iname event'ą pagal ID ir sprendžiam:
 *  • 200 confirmed → grąžina ID (idempotent success)
 *  • 200 cancelled → PATCH restore → grąžina ID
 *  • 404/410 → tombstone (Google saugo ~30 d.) → fallback: POST be `id` (Google priskirs)
 * Fallback išsaugo admin `force-recreate-calendar` veikimą po hard-delete'o.
 */
async function handleDuplicateEventId(
  token: string,
  base: string,
  eventId: string,
  b: BookingRow,
): Promise<string> {
  const getRes = await fetch(`${base}/${encodeURIComponent(eventId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (getRes.ok) {
    const existing = (await getRes.json().catch(() => ({}))) as { status?: string };
    if (existing.status !== "cancelled") return eventId; // egzistuoja + aktyvus
    // Cancelled — bandom resurrect'inti
    if (await tryRestoreCancelled(token, base, eventId, b)) return eventId;
    console.warn(`Calendar restore cancelled event ${eventId} failed, using fallback POST`);
  } else if (getRes.status !== 404 && getRes.status !== 410) {
    throw new Error(`Google Calendar GET on 409 conflict returned ${getRes.status}`);
  } else {
    // 404 / 410 = tombstone; deterministic ID nepanaudojamas iki tombstone period pabaigos
    console.warn(`Calendar deterministic ID ${eventId} tombstoned (${getRes.status}), using Google-assigned ID`);
  }
  // Fallback: POST BE `id` — Google pati priskiria naują (skirtingą) ID
  const res = await fetch(base, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(eventBody(b)),
  });
  if (!res.ok) {
    throw new Error(`Google Calendar POST fallback ${res.status}: ${await res.text().catch(() => "")}`);
  }
  const data = (await res.json()) as { id: string };
  return data.id;
}

/**
 * Sukuria (arba atnaujina, jei `b.gcal_event_id` yra) kalendoriaus įvykį.
 * Grąžina įvykio id arba null (jei nesukonfigūruota).
 *
 * IDEMPOTENCY: CREATE kelias POST'ina su deterministic ID iš booking UUID.
 * Pakartotinis kvietimas (webhook + patvirtinimo puslapis + cron + admin
 * force-recreate) tuo pačiu ID → 409 Conflict → GET verifikuoja + grąžina
 * tą patį ID. Vieno booking'o kalendoriuje visada egzistuoja tik VIENAS event'as.
 */
export async function syncBookingEvent(b: BookingRow): Promise<string | null> {
  if (!googleCalendarConfigured()) return null;
  const token = await getAccessToken();
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId())}/events`;
  const body = JSON.stringify(eventBody(b));

  if (b.gcal_event_id) {
    const res = await fetch(`${base}/${encodeURIComponent(b.gcal_event_id)}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body,
    });
    if (res.ok) {
      // Google kartais grąžina 200 net kai įvykis buvo ištrintas — atsakyme
      // matysime status:"cancelled". Tokiu atveju treat'inam kaip 404 ir
      // POST'inam naują, nes „resurrect" iš tokios būsenos nepavyktų.
      const bodyText = await res.text().catch(() => "");
      try {
        const parsed = JSON.parse(bodyText) as { status?: string };
        if (parsed.status !== "cancelled") return b.gcal_event_id;
      } catch {
        return b.gcal_event_id; // parse nepavyko — laikom sėkme
      }
      // krentam žemiau į POST — sukurti naują įvykį (deterministic ID keliu)
    } else if (res.status !== 404 && res.status !== 410) {
      // 410 Gone = įvykis ištrintas ir šiukšliadėžėje; laikom kaip 404 — kuriam naują.
      throw new Error(`Google Calendar PATCH ${res.status}: ${await res.text().catch(() => "")}`);
    }
    // 404 / 410 / cancelled — įvykis dingęs; sukuriame naują (kris žemiau).
  }

  // CREATE: POST su deterministic ID → idempotent (concurrent + retry-safe).
  const eventId = bookingEventId(b);
  const bodyWithId = JSON.stringify({ ...eventBody(b), id: eventId });
  const res = await fetch(base, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: bodyWithId,
  });
  if (res.ok) {
    const data = (await res.json()) as { id: string };
    return data.id;
  }
  if (res.status === 409) {
    return await handleDuplicateEventId(token, base, eventId, b);
  }
  throw new Error(`Google Calendar POST ${res.status}: ${await res.text().catch(() => "")}`);
}

/* ------------------------- Įvykių skaitymas ------------------------- */

/**
 * Užimtas kalendoriaus intervalas konkretaus tipo tikslams.
 * Skirta perkelti Moizmo (ar rankiniu būdu įrašytus) įvykius į prieinamumo
 * tikrintuvą, kad nauji klientai negalėtų rezervuoti to paties laiko.
 */
export type CalendarBusyInterval = {
  startMin: number; // minutės nuo dienos pradžios (Vilniaus laiko juosta)
  endMin: number;
  eventId: string;
  summary: string;
};

/** Skaido ISO 8601 datą (bet kokia laiko juosta) į Vilniaus vietinę datą + minutes. */
function toVilniusDateAndMin(iso: string): { date: string; min: number } | null {
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    // sv-SE formatuoja kaip YYYY-MM-DD HH:MM — patogu parsinti
    const fmt = new Intl.DateTimeFormat("sv-SE", {
      timeZone: TIME_ZONE,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hour12: false,
    });
    const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    const min = parseInt(parts.hour, 10) * 60 + parseInt(parts.minute, 10);
    return { date, min };
  } catch {
    return null;
  }
}

/**
 * Asmeninių įrašų spalva verslo kalendoriuje: „Vynuogė" (Grape, colorId 3).
 * Tokie įrašai (kirpimas, gydytojas ir pan.) rezervacijų laiko NEUŽIMA.
 */
export const PERSONAL_EVENT_COLOR_ID = "3";

/**
 * Ar kalendoriaus įrašas asmeninis ir neturi blokuoti rezervacijų?
 * Asmeninis = pažymėtas violetine „Vynuogė" spalva ARBA rodomas kaip „Laisvas"
 * (transparency: transparent). Kiti rankiniai įrašai (telefonu priimti
 * užsakymai, seni Moizmo įrašai) ir toliau užima laiką.
 */
export function isPersonalCalendarEvent(item: { colorId?: string; transparency?: string }): boolean {
  return item.colorId === PERSONAL_EVENT_COLOR_ID || item.transparency === "transparent";
}

/**
 * Grąžina užimtus intervalus konkrečiai datai iš Google Calendar.
 * `excludeEventIds` — savų (jau `bookings` lentelėje esančių) įvykių ID'ai,
 * kad išvengtume dvigubo skaičiavimo.
 *
 * `opts.throwOnError` — default false: klaidos loginamos, grąžinamas tuščias
 * sąrašas (backward-compat, naudinga diagnostikos endpoint'ams).
 * `true` — meta klaidą aukštyn (availability srautas: fail-closed, kad klientas
 * negalėtų rezervuoti laiko, kurį iš tiesų užima išorinis Calendar įvykis).
 * Kalendoriaus nekonfigūracija (`googleCalendarConfigured() === false`) NĖRA
 * klaida — abu režimai grąžina `[]`.
 */
export async function fetchCalendarBusyForDate(
  date: string,
  excludeEventIds: Set<string>,
  opts: { throwOnError?: boolean } = {},
): Promise<CalendarBusyInterval[]> {
  if (!googleCalendarConfigured()) return [];
  try {
    const token = await getAccessToken();
    // Vilnius = UTC+2/+3; UTC±12h dienos rėžis su atsarga (filtruosim vėliau).
    const dayStartUtc = new Date(`${date}T00:00:00Z`);
    const timeMin = new Date(dayStartUtc.getTime() - 12 * 3600_000).toISOString();
    const timeMax = new Date(dayStartUtc.getTime() + 36 * 3600_000).toISOString();

    const url = new URL(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId())}/events`,
    );
    url.searchParams.set("timeMin", timeMin);
    url.searchParams.set("timeMax", timeMax);
    url.searchParams.set("singleEvents", "true"); // išskaido pasikartojančius
    url.searchParams.set("orderBy", "startTime");
    url.searchParams.set("maxResults", "100");

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
      // Trumpai cache'inam — kalendorius nesikeičia sekundės greičiu
      next: { revalidate: 30 },
    });
    if (!res.ok) {
      const msg = `Calendar events fetch ${res.status}`;
      console.error(msg);
      if (opts.throwOnError) throw new Error(msg);
      return [];
    }
    const data = (await res.json()) as {
      items?: Array<{
        id?: string;
        summary?: string;
        status?: string;
        colorId?: string;
        transparency?: string;
        start?: { dateTime?: string; date?: string };
        end?: { dateTime?: string; date?: string };
      }>;
    };

    const out: CalendarBusyInterval[] = [];
    for (const item of data.items ?? []) {
      if (!item.id || item.status === "cancelled") continue;
      if (excludeEventIds.has(item.id)) continue; // mūsų pačių — praleidžiam
      if (isPersonalCalendarEvent(item)) continue; // asmeninis įrašas — laiko neužima
      const startIso = item.start?.dateTime;
      const endIso = item.end?.dateTime;
      if (!startIso || !endIso) continue; // visos-dienos įvykis — ignoruojam

      const s = toVilniusDateAndMin(startIso);
      const e = toVilniusDateAndMin(endIso);
      if (!s || !e) continue;

      // Perkėlimas per naktį — apkarpom į norimą dieną
      const startMin = s.date === date ? s.min : s.date < date ? 0 : -1;
      const endMin = e.date === date ? e.min : e.date > date ? 24 * 60 : -1;
      if (startMin < 0 || endMin < 0 || endMin <= startMin) continue;
      // Kartais end ties pat vidurnakčiu — tokį ignoruojam
      if (endMin === 0) continue;

      out.push({
        startMin,
        endMin,
        eventId: item.id,
        summary: item.summary || "Kalendorius",
      });
    }
    return out;
  } catch (e) {
    console.error("fetchCalendarBusyForDate error:", e);
    if (opts.throwOnError) throw e;
    return [];
  }
}

/** DEBUG ONLY — atveria vidinę getAccessToken funkciją diagnostikai. */
export const __debugGetAccessToken = getAccessToken;

/**
 * Grąžina visus kalendorius, prie kurių service account turi prieigą.
 * Diagnostikai — padeda išsiaiškinti, į kurį kalendorių Moizmo iš tiesų rašo.
 */
export async function listAccessibleCalendars(): Promise<
  Array<{ id: string; summary: string; primary: boolean; accessRole: string }>
> {
  if (!googleCalendarConfigured()) return [];
  try {
    const token = await getAccessToken();
    const res = await fetch(
      "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=100",
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) {
      console.error(`calendarList ${res.status}`);
      return [];
    }
    const data = (await res.json()) as {
      items?: Array<{
        id?: string; summary?: string; primary?: boolean; accessRole?: string;
      }>;
    };
    return (data.items ?? []).map((c) => ({
      id: c.id || "",
      summary: c.summary || "",
      primary: !!c.primary,
      accessRole: c.accessRole || "",
    }));
  } catch (e) {
    console.error("listAccessibleCalendars error:", e);
    return [];
  }
}

/** Ištrina kalendoriaus įvykį (atšaukus rezervaciją). */
export async function deleteBookingEvent(eventId: string): Promise<void> {
  if (!googleCalendarConfigured() || !eventId) return;
  const token = await getAccessToken();
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId())}/events/${encodeURIComponent(eventId)}`;
  const res = await fetch(url, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
  // 410/404 — jau ištrintas; laikome sėkme.
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    throw new Error(`Google Calendar DELETE ${res.status}: ${await res.text().catch(() => "")}`);
  }
}
