"use client";

/**
 * Rezervacijos srautas — bendras VR pabėgimo kambariui IR gimtadienio/šventės
 * paketams (vienas grafikas). 5 žingsniai:
 *   Tipas → Laikas → Dalyviai → Kontaktai → Apmokėjimas.
 * Šventei (party) „Dalyvių" žingsnio nėra: Tipas → Laikas → Papildymai →
 * Kontaktai → Apmokėjimas (svečių skaičius nurodomas kontaktų žingsnyje).
 * Kaina ir avansas rodomi iš @/lib/booking (tas pats šaltinis kaip serveryje).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { BOOKING, ADDONS, depositFor, toHHMM, maxOnlinePlayersFor, type BookingType } from "@/lib/booking/config";
import { activityEndMin } from "@/lib/booking/window";
import { roomsPrice, gamesPrice, grandTotal, formatEur } from "@/lib/booking/pricing";
import { WEEKDAY_OFFER } from "@/lib/offers";
import {
  PARTY_PACKAGES, PARTY_EXTRAS, getPartyPackage,
  partyTotal, partyDiscount, isDiscountDay, extraPrice, PARTY_WEEKDAY_DISCOUNT_EUR,
  PARTY_GUESTS_UNSPECIFIED, PARTY_BUNDLE, MOST_CHOSEN_EXTRA_ID, hasPartyBundle, partyBundleRegularPrice, partyBundleSavings,
  type PartyPackageId,
} from "@/lib/booking/packages";
import { isClosedHoliday } from "@/lib/booking/holidays";
import { validName, validPhone, validEmail } from "@/lib/booking/validation";
import { validCelebrantAge, ALL_INVITATION_LANGS } from "@/lib/booking/invitation";
import { BUSINESS } from "@/lib/bala-data";
import { getAttributionForSubmit } from "@/lib/attribution";
import { ANALYTICS_READY_EVENT, trackBookingStep, type BookingFunnelStep } from "@/lib/analytics";

type SlotStatus = { time: string; available: boolean };

// Rezervacijos fazės. Įprastam VR pabėgimo kambariui (room) "type" fazės nėra —
// pirmas žingsnis iškart yra laikas. Šventės paketams (party) pirmas žingsnis
// išlieka paketo pasirinkimas.
type Phase = "type" | "date" | "players" | "extras" | "contact" | "payment";
const PHASE_LABEL: Record<Phase, string> = {
  type: "Tipas",
  date: "Laikas",
  players: "Žaidėjai",
  extras: "Papildymai",
  contact: "Kontaktai",
  payment: "Apmokėjimas",
};

const MONTHS = ["Sausis","Vasaris","Kovas","Balandis","Gegužė","Birželis","Liepa","Rugpjūtis","Rugsėjis","Spalis","Lapkritis","Gruodis"];
const MONTHS_GEN = ["sausio","vasario","kovo","balandžio","gegužės","birželio","liepos","rugpjūčio","rugsėjo","spalio","lapkričio","gruodžio"];
const WD = ["Sk","Pr","An","Tr","Kt","Pn","Št"];

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export default function BookingFlow({ initialType, initialPkgId }: {
  initialType?: BookingType;
  initialPkgId?: string;
}) {
  // Iš anksto parinktas paketas (tik jei tipas — party ir paketas galiojantis)
  const initialPkg = initialType === "party"
    ? PARTY_PACKAGES.find((x) => x.id === initialPkgId)?.id ?? null
    : null;

  const today = useMemo(() => startOfDay(new Date()), []);
  const [viewMonth, setViewMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));

  // Kambariui ir komandiniams žaidimams tipo/paketo fazės nėra — pirmas žingsnis laikas.
  const roomOnly = initialType === "room" || initialType === "game";
  // Pradinis žingsnis: room — iškart laikas (1). Party su jau žinomu paketu —
  // peršokam paketo pasirinkimą (laikas = 2). Kitaip pradedam nuo pradžios.
  const [step, setStep] = useState(() => {
    if (roomOnly) return 1;
    if (initialType === "party" && initialPkg) return 2;
    return 1;
  });
  const [type, setType] = useState<BookingType | null>(initialType ?? null);

  // Šventei vietoj „Žaidėjų" — „Papildymai" (po datos/laiko, kai kaina jau aiški).
  const phases: Phase[] = roomOnly
    ? ["date", "players", "contact", "payment"]
    : type === "party"
    ? ["type", "date", "extras", "contact", "payment"]
    : ["type", "date", "players", "contact", "payment"];
  const lastStep = phases.length;
  const phase: Phase = phases[step - 1];
  const [typeLocked] = useState(!!initialType); // tipas parinktas iš URL (nerodom tipo kortelių)
  const [pkgId, setPkgId] = useState<PartyPackageId | null>(initialPkg);
  const [partyExtras, setPartyExtras] = useState<string[]>([]);

  const [date, setDate] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [slots, setSlots] = useState<SlotStatus[] | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  // FAIL-CLOSED: kai availability patikra nepavyksta, neleidžiam klientui
  // matyti laikų kaip laisvų — vietoje jų rodom klaidą + retry mygtuką.
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [slotsRetryToken, setSlotsRetryToken] = useState(0);

  // Client-side slot cache: raktas „date|type|pkg|addons" → paruošti seansai.
  // Grįžtant prie tos pačios dienos — atsakymas iš atminties, be network round-trip.
  // TTL 30s, kad nesikirstų su realiu užimtumu (backend'as siunčia SWR headerį).
  const slotCacheRef = useRef<Map<string, { slots: SlotStatus[]; ts: number }>>(new Map());
  const abortRef = useRef<AbortController | null>(null);
  const SLOT_TTL_MS = 30_000;

  function slotKey(d: string, t: BookingType, pkg: string | null, addonsCsv: string): string {
    return `${d}|${t}|${pkg ?? ""}|${addonsCsv}`;
  }

  /** Prefetch dienos slots'us fone (hover ant kalendoriaus). Naudoja tą patį cache.
   *  FAIL-CLOSED: klaidos atveju NECACHINAM — kad user'iui spragtelėjus datą,
   *  būtų atliktas šviežias fetch, o ne pateiktas tuščias masyvas kaip „nėra laikų". */
  function prefetchSlots(d: string, t: BookingType, pkg: string | null, addonsCsv: string) {
    const key = slotKey(d, t, pkg, addonsCsv);
    const hit = slotCacheRef.current.get(key);
    if (hit && Date.now() - hit.ts < SLOT_TTL_MS) return; // dar šviežia
    const params = new URLSearchParams({ date: d, type: t });
    if (pkg) params.set("pkg", pkg);
    if (addonsCsv) params.set("addons", addonsCsv);
    fetch(`/api/availability?${params.toString()}`)
      .then(async (r) => {
        if (!r.ok) return; // NECACHINAM klaidos — retry įvyks kai user pasirinks datą
        const data = await r.json();
        if (!Array.isArray(data?.slots)) return;
        slotCacheRef.current.set(key, { slots: data.slots as SlotStatus[], ts: Date.now() });
      })
      .catch(() => {});
  }

  const [players, setPlayers] = useState<number>(BOOKING.minPlayers);
  // Šventės svečių skaičius neprivalomas: null = klientas nenurodė (nerodomas laiškuose).
  const [partyGuests, setPartyGuests] = useState<number | null>(null);
  const [addons, setAddons] = useState<string[]>([]);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState({ name: false, phone: false, email: false });

  // Gimtadienio kvietimas svečiams (tik "party"; nemokamas)
  const [wantInvite, setWantInvite] = useState(false);
  const [inviteLangs, setInviteLangs] = useState<string[]>(["lt"]);
  const [celebrantName, setCelebrantName] = useState("");
  const [celebrantAge, setCelebrantAge] = useState("");

  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Dovanų kuponas (neprivalomas)
  const [voucherInput, setVoucherInput] = useState("");
  const [voucherCode, setVoucherCode] = useState<string | null>(null); // pritaikytas kodas
  const [voucherAmount, setVoucherAmount] = useState(0);
  const [voucherMsg, setVoucherMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [voucherChecking, setVoucherChecking] = useState(false);

  // Promo/lojalumo kodas (neprivalomas, nesikaupia su kuponu)
  const [promoInput, setPromoInput] = useState("");
  const [promoCode, setPromoCode] = useState<string | null>(null);
  const [promoDiscount, setPromoDiscount] = useState(0);
  const [promoMsg, setPromoMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [promoChecking, setPromoChecking] = useState(false);

  const pkg = type === "party" && pkgId ? getPartyPackage(pkgId) : undefined;

  // Kai keičiasi paketas — dalyvių skaičių laikom paketo ribose
  useEffect(() => {
    if (type === "party" && pkg) {
      setPlayers((p) => Math.min(Math.max(1, p), pkg.maxPlayers));
    } else if (type === "room" || type === "game") {
      // Veiksmo žaidimams — iki 10 bet kurią dieną. Kambariams šiandienai iki 6,
      // nuo rytojaus iki 10 (žr. maxOnlinePlayersFor). Pakeitus datą — apkarpom.
      const cap = maxOnlinePlayersFor(type, date);
      setPlayers((p) => Math.min(Math.max(BOOKING.minPlayers, p), cap));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, pkgId, date]);

  // Priedai, kurie eina į kainą / grafiką pagal tipą
  const activeAddons = type === "party" ? partyExtras : addons;
  const addonsKey = activeAddons.join(",");

  // Užkrauname laisvus laikus, kai turim tipą + datą (ir kai keičiasi trukmė).
  // Pirma tikrinam client cache — jei šviežias hit'as, atsakymas iš karto be network.
  useEffect(() => {
    if (!date || !type || (type === "party" && !pkgId)) return;

    const key = slotKey(date, type, pkgId, addonsKey);
    const cached = slotCacheRef.current.get(key);
    if (cached && Date.now() - cached.ts < SLOT_TTL_MS) {
      // Instant path — jokių loading spinnerių, jokio fetch.
      setSlots(cached.slots);
      setSlotsError(null);
      setSlotsLoading(false);
      setTime((t) => (t && cached.slots.some((s) => s.time === t && s.available) ? t : null));
      return;
    }

    // Nutraukiam ankstesnę užklausą (jei user greitai spragsi per datas)
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setSlotsLoading(true);
    setSlots(null);
    setSlotsError(null);
    const params = new URLSearchParams({ date, type });
    if (type === "party" && pkgId) params.set("pkg", pkgId);
    if (addonsKey) params.set("addons", addonsKey);
    // FAIL-CLOSED: tikrinam r.ok; klaidos atveju rodom klaidą, o NE tuščią sąrašą
    // (kad user'is neklaidingai nemanytų „šią dieną laisvų laikų nėra").
    fetch(`/api/availability?${params.toString()}`, { signal: ctrl.signal })
      .then(async (r) => {
        if (ctrl.signal.aborted) return;
        if (!r.ok) {
          setSlots(null);
          setSlotsError("Nepavyko patikrinti užimtumo. Bandykite dar kartą.");
          setTime(null);
          return;
        }
        const d = await r.json();
        if (!Array.isArray(d?.slots)) {
          setSlots(null);
          setSlotsError("Nepavyko patikrinti užimtumo. Bandykite dar kartą.");
          setTime(null);
          return;
        }
        const list = d.slots as SlotStatus[];
        slotCacheRef.current.set(key, { slots: list, ts: Date.now() });
        setSlots(list);
        setTime((t) => (t && list.some((s) => s.time === t && s.available) ? t : null));
      })
      .catch((err) => {
        if (ctrl.signal.aborted || err?.name === "AbortError") return;
        setSlots(null);
        setSlotsError("Nepavyko patikrinti užimtumo. Bandykite dar kartą.");
        setTime(null);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setSlotsLoading(false);
      });

    return () => { ctrl.abort(); };
  }, [date, type, pkgId, addonsKey, slotsRetryToken]);

  // Kainos. „rooms" — kaina už patį žaidimą (kambarys arba komandiniai žaidimai).
  const deposit = type ? depositFor(type) : 0;
  const rooms = type === "room" ? roomsPrice(players) : type === "game" ? gamesPrice(players) : 0;
  const total = type === "party" && pkg && date
    ? partyTotal(pkg, date, partyExtras)
    : type === "room"
    ? grandTotal(players, addons)
    : type === "game"
    ? gamesPrice(players)
    : 0;

  // Nuolaidos: kuponas ir promo — mutualiai išskirtiniai (patikrinta serveryje).
  const voucherDiscount = voucherCode ? Math.min(voucherAmount, total) : 0;
  const activePromoDiscount = promoCode ? Math.min(promoDiscount, total) : 0;
  const effectiveTotal = Math.max(0, total - voucherDiscount - activePromoDiscount);
  const onlineDue = Math.min(deposit, effectiveTotal);
  const onSite = effectiveTotal - onlineDue;

  // Žingsnių sekimas Meta: kiekvienas žingsnis siunčiamas vieną kartą, todėl
  // grįžimas „Atgal" skaičių nepadidina. Pikselis kraunasi po sutikimo, kartais
  // vėliau nei šis efektas, todėl kartojam po ANALYTICS_READY_EVENT.
  const sentStepsRef = useRef(new Set<BookingFunnelStep>());
  const funnelStep: BookingFunnelStep | null =
    phase === "players" || phase === "extras" ? "time_selected"
    : phase === "contact" ? "contact"
    : phase === "payment" ? "payment"
    : null;
  useEffect(() => {
    const attempt = () => {
      for (const s of funnelStep ? (["view", funnelStep] as const) : (["view"] as const)) {
        if (sentStepsRef.current.has(s)) continue;
        if (trackBookingStep(s, type ?? "unknown", s === "view" ? undefined : total)) {
          sentStepsRef.current.add(s);
        }
      }
    };
    attempt();
    window.addEventListener(ANALYTICS_READY_EVENT, attempt);
    return () => window.removeEventListener(ANALYTICS_READY_EVENT, attempt);
  }, [funnelStep, type, total]);

  // FIX #1 — Auto-clear promo state kai keičiasi kaina ar promo eligibility inputai.
  // Frontend'e cache'inta discount reikšmė iš /api/promo/validate tampa stale, kai
  // total/type/voucherCode/email pasikeičia po pritaikymo — serveris re-validuos
  // su naujom reikšmėm ir gali skaičiuoti kitą discount (arba atmesti kodą).
  // Kad klientas nepamatytų klaidingos „online due" sumos prieš Paysera charge,
  // nuvalom promo state ir reikalaujam pritaikyti iš naujo.
  //
  // SVARBU: sąlyginė guard'a `promoCode` reiškia, kad email tipavimas per-simbolis
  // BE aktyvaus promo NIEKO nedaro (vartotojas gali laisvai rašyti email prieš
  // pirmą apply). Tik JAU pritaikytas promo išsivalo, kai email keičiasi.
  //
  // setTimeout(0) — kad setState nekiltų sinchroniškai iš effect body (React
  // 19 lint rule set-state-in-effect), o tik po React'o commit'o.
  useEffect(() => {
    if (!promoCode) return;
    const timer = window.setTimeout(() => {
      setPromoCode(null);
      setPromoDiscount(0);
      setPromoMsg({ ok: false, text: "Rezervacijos duomenys pasikeitė — pritaikykite nuolaidos kodą iš naujo." });
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total, type, voucherCode, email]);

  async function applyVoucher() {
    const code = voucherInput.trim();
    if (!code) return;
    // FIX #2 — voucher ir promo negali būti aktyvūs vienu metu (server + DB atmestų).
    if (promoCode) {
      setVoucherMsg({ ok: false, text: "Aktyvus nuolaidos kodas — pirma jį pašalinkite, tada pritaikykite kuponą." });
      return;
    }
    setVoucherChecking(true);
    setVoucherMsg(null);
    try {
      const res = await fetch("/api/vouchers/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const d = await res.json();
      if (d.valid) {
        setVoucherCode(code);
        setVoucherAmount(Number(d.amount) || 0);
        setVoucherMsg({ ok: true, text: `Kuponas pritaikytas: −${formatEur(Math.min(Number(d.amount) || 0, total))} €` });
      } else {
        setVoucherCode(null);
        setVoucherAmount(0);
        setVoucherMsg({ ok: false, text: d.error || "Kuponas negalioja" });
      }
    } catch {
      setVoucherMsg({ ok: false, text: "Nepavyko patikrinti kodo" });
    } finally {
      setVoucherChecking(false);
    }
  }
  function clearVoucher() {
    setVoucherCode(null);
    setVoucherAmount(0);
    setVoucherMsg(null);
    setVoucherInput("");
  }

  async function applyPromo() {
    const code = promoInput.trim().toUpperCase();
    if (!code || !type) return;
    // FIX #2 — voucher ir promo negali būti aktyvūs vienu metu.
    if (voucherCode) {
      setPromoMsg({ ok: false, text: "Aktyvus dovanų kuponas — pirma jį pašalinkite, tada pritaikykite nuolaidos kodą." });
      return;
    }
    setPromoChecking(true);
    setPromoMsg(null);
    try {
      const res = await fetch("/api/promo/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, email, type, total, hasVoucher: !!voucherCode }),
      });
      const d = await res.json();
      if (d.ok) {
        setPromoCode(d.code);
        setPromoDiscount(Number(d.discount) || 0);
        setPromoMsg({ ok: true, text: `Kodas pritaikytas: −${formatEur(Number(d.discount) || 0)} €` });
      } else {
        setPromoCode(null);
        setPromoDiscount(0);
        setPromoMsg({ ok: false, text: d.error || "Kodas negalioja" });
      }
    } catch {
      setPromoMsg({ ok: false, text: "Nepavyko patikrinti kodo" });
    } finally {
      setPromoChecking(false);
    }
  }
  function clearPromo() {
    setPromoCode(null);
    setPromoDiscount(0);
    setPromoMsg(null);
    setPromoInput("");
  }

  // Kvietimo duomenys pakankami tęsti? (personalizuotam reikia vardo + amžiaus)
  const inviteAge = parseInt(celebrantAge, 10);
  function inviteReady(): boolean {
    if (type !== "party" || !wantInvite) return true;
    return celebrantName.trim().length >= 1 && validCelebrantAge(inviteAge);
  }

  function canProceed(): boolean {
    switch (phase) {
      case "type": return type === "room" || type === "game" || (type === "party" && !!pkgId);
      // FAIL-CLOSED: negalim tęsti kol availability patikra nepatvirtinta
      // (slotsError !== null → user matys retry mygtuką, o ne Toliau).
      case "date": return !!(date && time) && !slotsError && slots !== null;
      case "players": return players >= 1;
      case "extras": return true; // priedai nebūtini
      case "contact": return validName(name) && validPhone(phone) && validEmail(email) && inviteReady();
      case "payment": return agreed;
      default: return false;
    }
  }

  async function submit() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type, packageId: pkgId, date, time,
          players: type === "party" ? (partyGuests ?? PARTY_GUESTS_UNSPECIFIED) : players,
          addons: activeAddons, name, phone, email, note,
          voucherCode: voucherCode || undefined,
          promoCode: promoCode || undefined,
          ...(type === "party" && wantInvite
            ? {
                invitationType: "personalized",
                invitationLangs: inviteLangs,
                celebrantName: celebrantName.trim(),
                celebrantAge: inviteAge,
              }
            : type === "party" && celebrantName.trim() && validCelebrantAge(inviteAge)
            ? { celebrantName: celebrantName.trim(), celebrantAge: inviteAge }
            : {}),
          attribution: getAttributionForSubmit(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Nepavyko sukurti rezervacijos");
      if (type) trackBookingStep("payment_redirect", type, total);
      window.location.href = data.paymentUrl; // į Montonio apmokėjimą
    } catch (e) {
      setError(e instanceof Error ? e.message : "Įvyko klaida");
      setSubmitting(false);
    }
  }

  function next() {
    if (!canProceed()) return;
    if (step < lastStep) setStep(step + 1);
    else submit();
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function back() {
    if (step > 1) setStep(step - 1);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // Antraštė + įvadas — pilno pločio virš dviejų kolonų, kad suvestinė dešinėje
  // sulygiuotų su kairės pusės turinio blokais (paketais, kalendoriumi ir t. t.).
  const partyOnly = typeLocked && type === "party";
  const headByPhase: Record<Phase, { title: string; intro: string }> = {
    type: {
      title: partyOnly ? "Pasirinkite paketą" : "Ką rezervuojate?",
      intro: partyOnly
        ? "Visi paketai — su VR instruktoriumi ir privačia 220 m² erdve."
        : "Pasirinkite įprastą VR pabėgimo kambario apsilankymą arba gimtadienio šventę.",
    },
    date: {
      title: "Data ir laikas",
      intro:
        type === "party"
          ? ""
          : type === "game"
          ? "Rezervuok VR veiksmo žaidimų laiką. 3 žaidimai, ~45 min."
          : "Rezervuok VR pabėgimo kambario laiką. Konkretų scenarijų pasirinksi atvykęs.",
    },
    players: {
      title: "Žaidėjai",
      intro:
        type === "party"
          ? "Minimalus žaidėjų amžius – 7 metai. Jaunesni svečiai VR žaisti negalės."
          : type === "game"
          ? `2–${BOOKING.maxPlayers} žaidėjų.`
          : maxOnlinePlayersFor("room", date) >= BOOKING.maxPlayers
          ? `2–${BOOKING.maxPlayers} žaidėjų. Daugiau nei ${BOOKING.maxOnlinePlayers} – žaisite dviem komandomis vienu metu.`
          : `Šiandienai internetu – 2–${BOOKING.maxOnlinePlayers} žaidėjai. ${BOOKING.maxOnlinePlayers + 1}–${BOOKING.maxPlayers} žaidėjų grupę internetu galima rezervuoti nuo rytojaus.`,
    },
    extras: {
      title: "Papildymai",
      intro: "Nebūtina — bet šie priedai šventę padaro įsimintinesnę.",
    },
    contact: {
      title: "Tavo kontaktai",
      intro: "Į šiuos duomenis atsiųsime patvirtinimą ir priminimą prieš vizitą.",
    },
    payment: {
      title: "Apmokėjimas",
      intro: `Vietai rezervuoti sumokamas ${formatEur(deposit)} € avansas. Likutį sumokėsi vietoje.`,
    },
  };
  const head = headByPhase[phase];
  const nextLabel = submitting
    ? "Palaukite…"
    : step === lastStep
    ? onlineDue > 0
      ? `Sumokėti ${formatEur(onlineDue)} € ›`
      : "Patvirtinti rezervaciją ›"
    : "Toliau ›";
  const nextDisabled = !canProceed() || submitting;
  // Kodėl „Toliau" neaktyvus — rodoma šalia mygtuko.
  const disabledHint = !nextDisabled || submitting ? "" :
    phase === "type" ? "Pasirinkite paketą" :
    phase === "date" ? (!date ? "Pasirinkite datą" : !time ? "Pasirinkite laiką" : "") :
    phase === "contact" ? "Užpildykite vardą, telefoną ir el. paštą" :
    phase === "payment" ? "Pažymėkite sutikimą su taisyklėmis" : "";

  return (
    <div>
      <Steps phases={phases} step={step} />

      <div className="mt-5">
        <StepHead title={head.title} />
        {head.intro && <p className="mt-2 max-w-[64ch] text-sm text-smoke">{head.intro}</p>}
      </div>

      <div className="mt-6 grid gap-7 lg:grid-cols-[1fr_320px] items-start">
        <div>
          {phase === "type" && (
            <StepType
              locked={typeLocked}
              type={type}
              setType={(t) => { setType(t); setTime(null); if (t === "room") setPkgId(null); }}
              pkgId={pkgId}
              setPkgId={(id) => { setPkgId(id); setTime(null); }}
            />
          )}
          {phase === "date" && (
            <StepDate
              today={today}
              viewMonth={viewMonth}
              setViewMonth={setViewMonth}
              date={date}
              setDate={(d) => { setDate(d); setTime(null); }}
              time={time}
              setTime={setTime}
              slots={slots}
              slotsLoading={slotsLoading}
              slotsError={slotsError}
              onRetrySlots={() => setSlotsRetryToken((n) => n + 1)}
              type={type!}
              pkg={pkg}
              partyExtras={partyExtras}
              setPartyExtras={setPartyExtras}
              onHoverDay={(iso) => {
                if (!type || (type === "party" && !pkgId)) return;
                prefetchSlots(iso, type, pkgId, addonsKey);
              }}
              block={type === "party" && pkg && time
                ? { start: time, end: toHHMM(activityEndMin("party", time, pkgId, partyExtras)) }
                : null}
            />
          )}
          {phase === "players" && (
            <StepPlayers
              type={type!} pkg={pkg} date={date}
              players={players} setPlayers={setPlayers}
              addons={addons} setAddons={setAddons} rooms={rooms}
              voucher={{
                input: voucherInput,
                setInput: setVoucherInput,
                applied: voucherCode,
                checking: voucherChecking,
                msg: voucherMsg,
                apply: applyVoucher,
                clear: clearVoucher,
              }}
              voucherDiscount={voucherDiscount}
            />
          )}
          {phase === "extras" && pkg && (
            <StepExtras pkgId={pkg.id} partyExtras={partyExtras} setPartyExtras={setPartyExtras} />
          )}
          {phase === "contact" && (
            <StepContact
              guests={type === "party" && pkg ? { players: partyGuests, setPlayers: setPartyGuests, max: pkg.maxPlayers } : null}
              name={name} setName={setName}
              phone={phone} setPhone={setPhone}
              email={email} setEmail={setEmail}
              note={note} setNote={setNote}
              touched={touched} setTouched={setTouched}
              isParty={type === "party"}
              invite={{
                want: wantInvite, setWant: setWantInvite,
                langs: inviteLangs, setLangs: setInviteLangs,
                name: celebrantName, setName: setCelebrantName,
                age: celebrantAge, setAge: setCelebrantAge,
                date, time, phone,
                endTime: type === "party" && time && pkgId
                  ? toHHMM(activityEndMin("party", time, pkgId, activeAddons))
                  : null,
              }}
            />
          )}
          {phase === "payment" && (
            <StepPayment
              deposit={deposit}
              onlineDue={onlineDue}
              onSite={onSite}
              voucherDiscount={voucherDiscount}
              promoDiscount={activePromoDiscount}
              error={error}
              agreed={agreed}
              setAgreed={setAgreed}
              voucher={{
                input: voucherInput,
                setInput: setVoucherInput,
                applied: voucherCode,
                checking: voucherChecking,
                msg: voucherMsg,
                apply: applyVoucher,
                clear: clearVoucher,
              }}
              promo={{
                input: promoInput,
                setInput: setPromoInput,
                applied: promoCode,
                checking: promoChecking,
                msg: promoMsg,
                apply: applyPromo,
                clear: clearPromo,
              }}
            />
          )}
        </div>

        <div className="lg:sticky lg:top-6 flex flex-col gap-4">
          <Summary
            phase={phase}
            type={type}
            pkg={pkg}
            date={date}
            time={time}
            players={players}
            addons={addons}
            partyExtras={partyExtras}
            rooms={rooms}
            total={total}
            voucherDiscount={voucherDiscount}
            promoDiscount={activePromoDiscount}
            onlineDue={onlineDue}
            onSite={onSite}
          />
          {/* Desktop navigacija — prie santraukos, aukščiau ir gerai matoma */}
          <div className="hidden lg:flex flex-col gap-2">
            <button
              onClick={next}
              disabled={nextDisabled}
              style={{ padding: "16px 24px" }}
              className="w-full rounded-2xl bg-volt text-volt-ink font-extrabold text-[18px] shadow-[0_8px_24px_var(--btn-glow,rgba(255,228,0,.5))] transition hover:-translate-y-0.5 disabled:opacity-60 disabled:translate-y-0 disabled:shadow-none disabled:cursor-not-allowed"
            >
              {nextLabel}
            </button>
            {disabledHint && <p className="text-center text-[13px] text-smoke">{disabledHint}</p>}
            <button
              onClick={back}
              className={`text-smoke hover:text-white font-bold text-[15px] py-1 ${step === 1 ? "hidden" : ""}`}
            >
              ‹ Atgal
            </button>
          </div>
        </div>
      </div>

      {/* Mobili navigacija — prilipdyta apačioje */}
      <div className="lg:hidden sticky bottom-0 z-20 -mx-5 mt-6 border-t border-line bg-ink/95 backdrop-blur px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {disabledHint && <p className="mb-2 text-center text-[13px] text-smoke">{disabledHint}</p>}
        <div className="flex items-center justify-between gap-3">
          <button
            onClick={back}
            style={{ padding: "12px 4px" }}
            className={`text-smoke hover:text-white font-bold text-[16px] ${step === 1 ? "invisible" : ""}`}
          >
            ‹ Atgal
          </button>
          <button
            onClick={next}
            disabled={nextDisabled}
            style={{ padding: "14px 36px" }}
            className="flex-1 max-w-[240px] rounded-2xl bg-volt text-volt-ink font-extrabold text-[17px] shadow-[0_8px_24px_var(--btn-glow,rgba(255,228,0,.5))] transition hover:-translate-y-0.5 disabled:opacity-60 disabled:translate-y-0 disabled:shadow-none disabled:cursor-not-allowed"
          >
            {nextLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Progress ---------------- */
function Steps({ phases, step }: { phases: Phase[]; step: number }) {
  return (
    <ol
      role="list"
      aria-label="Rezervacijos žingsniai"
      className="flex flex-wrap items-center gap-y-3"
    >
      {phases.map((p, i) => {
        const n = i + 1;
        const active = step === n;
        const done = step > n;
        return (
          <li key={p} className="flex items-center">
            <div
              className={`flex items-center gap-2.5 ${
                active ? "text-white" : done ? "text-smoke" : "text-smoke-2"
              }`}
              aria-current={active ? "step" : undefined}
            >
              <span
                className={`grid h-9 w-9 flex-none place-items-center rounded-full text-[13px] font-bold transition ${
                  active
                    ? "bg-volt text-volt-ink shadow-[0_0_0_4px_rgba(255,228,0,0.18)]"
                    : done
                    ? "bg-genre-green/15 text-genre-green ring-1 ring-inset ring-genre-green/40"
                    : "bg-ink-card ring-1 ring-inset ring-line-strong"
                }`}
              >
                {done ? "✓" : n}
              </span>
              <span
                className={`hidden sm:inline text-[13px] font-semibold uppercase tracking-wide ${
                  active ? "text-white" : done ? "text-smoke" : "text-smoke-2"
                }`}
              >
                {PHASE_LABEL[p]}
              </span>
            </div>
            {n < phases.length && (
              <span
                aria-hidden
                className={`mx-3 h-px w-6 sm:w-8 ${done ? "bg-genre-green/50" : "bg-line-strong"}`}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}

/* ---------------- Step 1: Type + package ---------------- */
function StepType({ locked, type, setType, pkgId, setPkgId }: {
  locked: boolean; type: BookingType | null; setType: (t: BookingType) => void;
  pkgId: PartyPackageId | null; setPkgId: (id: PartyPackageId) => void;
}) {
  // Kai tipas parinktas iš URL (pvz. iš gimtadienių puslapio) — nerodom tipo
  // kortelių, iškart tik paketo pasirinkimą.
  const partyOnly = locked && type === "party";

  return (
    <div>
      {!partyOnly && (
        <div className="grid gap-3 sm:grid-cols-2 max-w-[620px]">
          <TypeCard
            active={type === "room"}
            onClick={() => setType("room")}
            emoji="🥽"
            title="VR pabėgimo kambarys"
            desc="Įprastas apsilankymas 2–10 žaidėjų. Scenarijų renkatės vietoje."
          />
          <TypeCard
            active={type === "party"}
            onClick={() => setType("party")}
            emoji="🎂"
            title="Gimtadienio šventė"
            desc="Pilna šventė su vaišėms skirtu laiku ir instruktoriumi."
          />
        </div>
      )}

      {type === "party" && (
        <>
          {!partyOnly && <h3 className="font-display uppercase text-lg mt-8 mb-3">Pasirinkite paketą</h3>}
          <div className="grid gap-3 sm:grid-cols-3">
            {PARTY_PACKAGES.map((p) => {
              const on = pkgId === p.id;
              return (
                <button
                  key={p.id}
                  onClick={() => setPkgId(p.id)}
                  style={{ padding: "20px 22px" }}
                  className={`flex h-full flex-col rounded-2xl border text-left transition ${
                    on ? "border-volt bg-volt/10" : "border-line bg-ink-card hover:border-line-strong"
                  }`}
                >
                  {/* Fiksuoto aukščio ženkliuko eilutė — kad pavadinimai visose kortelėse sutaptų */}
                  <div className="mb-2 flex h-[20px] items-center justify-between gap-2">
                    {p.featured ? (
                      <span className="inline-block rounded-full bg-volt/20 px-2 py-0.5 text-[10px] font-bold uppercase text-volt">
                        Populiariausias
                      </span>
                    ) : <span />}
                    {on && (
                      <span aria-label="Pasirinkta" className="grid h-6 w-6 flex-none place-items-center rounded-full bg-volt text-[13px] font-extrabold text-volt-ink">
                        ✓
                      </span>
                    )}
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-display text-xl uppercase">{p.name}</span>
                    <span className="font-mono text-sm text-smoke-2 whitespace-nowrap">{p.durationLabel}</span>
                  </div>
                  <p className="mt-1 flex-1 text-[13px] text-smoke">{p.tagline}</p>
                  <div className="mt-4 flex items-baseline gap-2">
                    <span className="font-display text-2xl">€{p.price}</span>
                    <span className="text-xs text-smoke-2">iki {p.maxPlayers} žaid.</span>
                  </div>
                  {WEEKDAY_OFFER.active && (
                    <span className="mt-2 inline-block self-start rounded bg-volt/15 px-2 py-0.5 text-[12px] font-bold text-volt">
                      €{p.price - PARTY_WEEKDAY_DISCOUNT_EUR} pirm.–ketv.
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {WEEKDAY_OFFER.active && (
            <p className="mt-3 text-[12.5px] leading-snug text-smoke">
              <b className="text-volt">{WEEKDAY_OFFER.amountLabel} pirm.–ketv.</b> pritaikoma pasirinkus datą. {WEEKDAY_OFFER.finePrint}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function TypeCard({ active, onClick, emoji, title, desc }: {
  active: boolean; onClick: () => void; emoji: string; title: string; desc: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex flex-col gap-2 rounded-2xl border px-5 py-5 text-left transition ${
        active ? "border-volt bg-volt/10" : "border-line bg-ink-card hover:border-line-strong"
      }`}
    >
      <span className="text-3xl">{emoji}</span>
      <span className="font-display uppercase text-lg leading-tight">{title}</span>
      <span className="text-[13px] text-smoke">{desc}</span>
    </button>
  );
}

/* ---------------- Step 2: Date + Time ---------------- */
function StepDate({ today, viewMonth, setViewMonth, date, setDate, time, setTime, slots, slotsLoading, slotsError, onRetrySlots, type, pkg, partyExtras, setPartyExtras, block, onHoverDay }: {
  today: Date; viewMonth: Date; setViewMonth: (d: Date) => void;
  date: string | null; setDate: (d: string) => void;
  time: string | null; setTime: (t: string) => void;
  slots: SlotStatus[] | null; slotsLoading: boolean;
  slotsError: string | null; onRetrySlots: () => void;
  type: BookingType; pkg: ReturnType<typeof getPartyPackage>;
  partyExtras: string[]; setPartyExtras: (a: string[]) => void;
  block: { start: string; end: string } | null;
  onHoverDay?: (iso: string) => void;
}) {
  const y = viewMonth.getFullYear();
  const m = viewMonth.getMonth();
  const first = new Date(y, m, 1);
  const startDow = (first.getDay() + 6) % 7; // Pr = 0
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const prevDisabled = y === today.getFullYear() && m <= today.getMonth();

  const cells: (number | null)[] = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  return (
    <div>
      <div className="grid gap-6 sm:grid-cols-2">
        <div className="rounded-2xl border border-line bg-ink-card p-4">
          <div className="flex items-center justify-between mb-3">
            <button
              onClick={() => setViewMonth(new Date(y, m - 1, 1))}
              disabled={prevDisabled}
              className="grid h-8 w-8 place-items-center rounded-lg border border-line hover:border-volt disabled:opacity-30 disabled:cursor-not-allowed"
              aria-label="Ankstesnis mėnuo"
            >‹</button>
            <span className="font-display uppercase text-base">{MONTHS[m]} {y}</span>
            <button
              onClick={() => setViewMonth(new Date(y, m + 1, 1))}
              className="grid h-8 w-8 place-items-center rounded-lg border border-line hover:border-volt"
              aria-label="Kitas mėnuo"
            >›</button>
          </div>
          <div className="grid grid-cols-7 gap-1 mb-1.5">
            {["Pr","An","Tr","Kt","Pn","Št","Sk"].map((d) => (
              <span key={d} className="text-center text-[10px] font-mono text-smoke-2">{d}</span>
            ))}
          </div>
          <div className="@container grid grid-cols-7 gap-1">
            {cells.map((d, i) => {
              if (d === null) return <span key={`e${i}`} />;
              const cellDate = new Date(y, m, d);
              const iso = ymd(cellDate);
              const past = startOfDay(cellDate) < today;
              const closed = isClosedHoliday(iso); // Kalėdos — uždaryta
              const disabled = past || closed;
              const isToday = startOfDay(cellDate).getTime() === today.getTime();
              const selected = date === iso;
              const discount = type === "party" && !disabled && isDiscountDay(iso);
              return (
                <button
                  key={d}
                  onClick={() => setDate(iso)}
                  onMouseEnter={disabled ? undefined : () => onHoverDay?.(iso)}
                  onFocus={disabled ? undefined : () => onHoverDay?.(iso)}
                  disabled={disabled}
                  className={`relative flex aspect-square flex-col items-center justify-center gap-[3px] rounded-lg text-sm font-semibold transition ${
                    selected
                      ? "bg-volt text-volt-ink"
                      : disabled
                      ? `text-smoke-2 opacity-35 cursor-not-allowed ${closed ? "line-through" : ""}`
                      : discount
                      ? "bg-volt/15 ring-1 ring-inset ring-volt/40 hover:bg-volt/25"
                      : "hover:bg-white/5"
                  }`}
                  title={closed ? "Kalėdos — uždaryta" : discount ? WEEKDAY_OFFER.label : undefined}
                >
                  <span className="leading-none">{d}</span>
                  {isToday && <span className={`absolute ${discount ? "top-1" : "bottom-1"} h-1 w-1 rounded-full ${selected ? "bg-volt-ink" : "bg-volt"}`} />}
                  {/* Etiketė po skaičiumi (ne ant jo); siaurame kalendoriuje — mažesnė (container query). */}
                  {discount && (
                    <span className={`whitespace-nowrap rounded px-[3px] py-[1px] text-[8px] font-extrabold leading-none tracking-tight @[260px]:px-1 @[260px]:py-[2px] @[260px]:text-[10px] ${selected ? "bg-volt-ink/15 text-volt-ink" : "bg-volt text-volt-ink"}`}>
                      −{PARTY_WEEKDAY_DISCOUNT_EUR} €
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h4 className="font-display uppercase text-base text-white">Laisvi seansai</h4>
            {date && <span className="font-mono text-[11px] uppercase tracking-wide text-smoke-2">{fmtDateGen(date)}</span>}
          </div>
          {!date && (
            <div className="flex items-start gap-3 rounded-xl border border-dashed border-line-strong bg-ink-card/40 px-4 py-4">
              <span className="grid h-8 w-8 flex-none place-items-center rounded-full bg-volt/15 text-volt text-base">←</span>
              <div>
                <p className="text-[13.5px] font-semibold text-white">Pirma pasirink dieną</p>
                <p className="mt-0.5 text-xs text-smoke-2">Kalendoriuje kairėje pažymėk pageidaujamą datą.</p>
              </div>
            </div>
          )}
          {date && slotsLoading && (
            <p className="flex items-center gap-2 text-smoke text-sm">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-volt" /> Kraunama…
            </p>
          )}
          {date && !slotsLoading && slotsError && (
            <div className="rounded-lg border border-genre-pink/50 bg-genre-pink/[.08] px-3 py-3 text-sm text-white">
              <p className="mb-2">{slotsError}</p>
              <button
                type="button"
                onClick={onRetrySlots}
                className="rounded-lg border border-genre-pink px-3 py-1.5 text-[13px] font-semibold text-genre-pink hover:bg-genre-pink/10"
              >
                Bandyti dar kartą
              </button>
            </div>
          )}
          {date && !slotsLoading && !slotsError && slots && (
            <div className="grid grid-cols-3 gap-2">
              {slots.map((s) => (
                <button
                  key={s.time}
                  onClick={() => s.available && setTime(s.time)}
                  disabled={!s.available}
                  className={`rounded-lg border py-2.5 text-sm font-semibold transition ${
                    time === s.time
                      ? "border-volt bg-volt text-volt-ink shadow-[0_4px_14px_-4px_rgba(255,228,0,.5)]"
                      : s.available
                      ? "border-line bg-ink-card text-white hover:border-volt hover:bg-volt/5"
                      : "border-line opacity-30 line-through cursor-not-allowed"
                  }`}
                >
                  {s.time}
                </button>
              ))}
            </div>
          )}
          {date && !slotsLoading && !slotsError && slots && slots.every((s) => !s.available) && (
            <p className="mt-3 rounded-lg border border-line bg-ink-card/60 px-3 py-2.5 text-sm text-smoke">
              Šią dieną laisvų laikų nėra. Pasirink kitą dieną.
            </p>
          )}
          {/* „Papildomas laikas" keičia šventės trukmę, todėl renkamas čia (prieš laiką), o ne papildymų žingsnyje. */}
          {type === "party" && pkg && date && (() => {
            const e = PARTY_EXTRAS.find((x) => x.id === "extratime");
            if (!e) return null;
            const on = partyExtras.includes(e.id);
            return (
              <button
                type="button"
                onClick={() => setPartyExtras(on ? partyExtras.filter((x) => x !== e.id) : [...partyExtras, e.id])}
                style={{ padding: "12px 20px" }}
                className={`mt-4 flex w-full items-center gap-3 rounded-xl border text-left ${on ? "border-volt bg-volt/10" : "border-line bg-ink-card hover:border-line-strong"}`}
              >
                <span className={`grid h-5 w-5 flex-none place-items-center rounded-md border-2 text-volt-ink text-xs font-extrabold ${on ? "bg-volt border-volt" : "border-line-strong"}`}>{on ? "✓" : ""}</span>
                <span className="flex-1">
                  <b className="text-[15px]">{e.name}</b>
                  <span className="block text-xs text-smoke-2">{e.desc}</span>
                </span>
                <span className="font-mono font-semibold whitespace-nowrap">+{extraPrice(e, pkg.id)} €</span>
              </button>
            );
          })()}
          {type === "party" && pkg && time && block && (
            <p className="mt-4 rounded-lg border border-volt/25 bg-volt/[.05] px-3 py-2.5 text-[12.5px] leading-[1.5] text-smoke">
              Šventė {time}. Ateiti galima 15 min. anksčiau. Salė rezervuojama nuo <b className="text-white">{block.start}</b> iki <b className="text-white">{block.end}</b>.{" "}
              Išeiti būtina iki {addMin(block.end, 5)}.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- Step 3: Players (+ extras) ---------------- */
function StepPlayers({ type, pkg, date, players, setPlayers, addons, setAddons, rooms, voucher, voucherDiscount }: {
  type: BookingType; pkg: ReturnType<typeof getPartyPackage>; date: string | null;
  players: number; setPlayers: (n: number) => void;
  addons: string[]; setAddons: (a: string[]) => void; rooms: number;
  voucher: VoucherUI; voucherDiscount: number;
}) {
  const min = type === "party" ? 1 : BOOKING.minPlayers;
  // Veiksmo žaidimams — visa fizinė talpa (iki 10); kambariams šiandienai iki 6,
  // nuo rytojaus iki 10.
  const max = type === "party" && pkg
    ? pkg.maxPlayers
    : type === "room" || type === "game"
    ? maxOnlinePlayersFor(type, date)
    : BOOKING.maxOnlinePlayers;
  // Įspėjimas: kambarys šiandienai, pasiekta 6 žaidėjų riba — 7–10 tik nuo rytojaus.
  const bigGroup = type === "room" && max < BOOKING.maxPlayers && players >= max;
  // Informacija: 7+ žaidėjai žais dviem komandomis.
  const twoTeams = type === "room" && players > BOOKING.maxOnlinePlayers;
  // Kupono laukelis paslėptas iki paspaudimo („nebūtina" daugumai — nesiūlyti aktyviai)
  const [voucherOpen, setVoucherOpen] = useState(!!voucher.applied);

  return (
    <div>
      <div className="flex flex-col gap-5 max-w-[460px]">
        <div className="flex items-center justify-between rounded-2xl border border-line bg-ink-card px-6 py-5">
          <div>
            <h3 className="font-display uppercase text-lg">{type === "party" ? "Planuojamas žaidėjų skaičius" : "Žaidėjų skaičius"}</h3>
            {(type === "room" || type === "game") && (
              <p className="text-xs text-smoke-2 mt-1">
                {formatEur(rooms)} € grupei ({formatEur(rooms / players)} €/asm.)
              </p>
            )}
            {type === "party" && pkg && (
              <p className="text-xs text-smoke-2 mt-1">{pkg.name} šventė · iki {pkg.maxPlayers} žaidėjų.</p>
            )}
          </div>
          <div className="flex items-center gap-4">
            <button
              onClick={() => setPlayers(Math.max(min, players - 1))}
              disabled={players <= min}
              className="grid h-10 w-10 place-items-center rounded-full border border-line-strong text-2xl leading-none hover:border-volt disabled:opacity-30 disabled:cursor-not-allowed"
            >−</button>
            <span className="font-display text-3xl w-9 text-center">{players}</span>
            <button
              onClick={() => setPlayers(Math.min(max, players + 1))}
              disabled={players >= max}
              className="grid h-10 w-10 place-items-center rounded-full border border-line-strong text-2xl leading-none hover:border-volt disabled:opacity-30 disabled:cursor-not-allowed"
            >+</button>
          </div>
        </div>

        {bigGroup && (
          <div className="rounded-xl border border-volt/40 bg-volt/10 px-4 py-3.5">
            <p className="text-sm text-white font-semibold">
              {BOOKING.maxOnlinePlayers + 1}–{BOOKING.maxPlayers} žaidėjų grupei
            </p>
            <p className="text-sm text-smoke mt-0.5">
              Internetu galima rezervuoti nuo rytojaus – grįžkite ir pasirinkite kitą dieną.
              Šiandienai skambinkite{" "}
              <a href={BUSINESS.phoneHref} className="font-bold text-volt whitespace-nowrap hover:underline">
                {BUSINESS.phoneDisplay}
              </a>
            </p>
          </div>
        )}

        {twoTeams && (
          <div className="rounded-xl border border-line bg-ink-card px-4 py-3.5">
            <p className="text-sm text-smoke">
              Daugiau nei {BOOKING.maxOnlinePlayers} žaidėjų – žaisite dviem komandomis vienu metu (pvz. 4 + 4).
            </p>
          </div>
        )}

        {type === "room" && ADDONS.length > 0 && (
          <div>
            <h4 className="font-mono text-sm uppercase tracking-wider text-smoke-2 mb-3">Papildomai</h4>
            <div className="flex flex-col gap-2.5">
              {ADDONS.map((a) => {
                const on = addons.includes(a.id);
                return (
                  <button
                    key={a.id}
                    onClick={() => setAddons(on ? addons.filter((x) => x !== a.id) : [...addons, a.id])}
                    className={`flex items-center gap-3 rounded-xl border px-4 py-3.5 text-left ${on ? "border-volt bg-volt/10" : "border-line bg-ink-card hover:border-line-strong"}`}
                  >
                    <span className={`grid h-5.5 w-5.5 place-items-center rounded-md border-2 text-volt-ink text-xs font-extrabold ${on ? "bg-volt border-volt" : "border-line-strong"}`}>{on ? "✓" : ""}</span>
                    <span className="flex-1">
                      <b className="text-[15px]">{a.name}</b>
                      <span className="block text-xs text-smoke-2">{a.desc}</span>
                    </span>
                    <span className="font-mono font-semibold">+{a.price} €</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Dovanų kuponas — paslėptas iki paspaudimo (daugumai neaktualus) */}
        <div>
          {voucher.applied ? (
            <div className="flex items-center gap-3 rounded-xl border border-genre-green/55 bg-genre-green/10 px-4 py-3">
              <span className="text-genre-green">✓</span>
              <span className="flex-1 text-sm">
                <b className="font-mono">{voucher.applied}</b>
                <span className="block text-xs text-smoke-2">Kuponas pritaikytas: −{formatEur(voucherDiscount)} €</span>
              </span>
              <button type="button" onClick={voucher.clear} className="text-[12.5px] font-semibold text-smoke hover:text-genre-pink">Pašalinti</button>
            </div>
          ) : voucherOpen ? (
            <>
              <label className="block font-mono text-[11px] uppercase tracking-wider text-smoke-2 mb-1.5">🎁 Dovanų kupono kodas</label>
              <div className="flex gap-2">
                <input
                  value={voucher.input}
                  onChange={(e) => voucher.setInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); voucher.apply(); } }}
                  autoComplete="off"
                  className="flex-1 rounded-xl border border-line bg-ink-card px-3.5 py-3 font-mono text-white focus:outline-none focus:border-volt"
                />
                <button
                  type="button"
                  onClick={voucher.apply}
                  disabled={voucher.checking || !voucher.input.trim()}
                  className="rounded-xl border border-line-strong px-4 py-3 text-sm font-bold hover:border-volt hover:text-volt disabled:opacity-40"
                >
                  {voucher.checking ? "…" : "Taikyti"}
                </button>
              </div>
              {voucher.msg && !voucher.msg.ok && (
                <p className="mt-1.5 text-[12.5px] font-semibold text-genre-pink">{voucher.msg.text}</p>
              )}
              <button
                type="button"
                onClick={() => { voucher.setInput(""); setVoucherOpen(false); }}
                className="mt-2 text-[12.5px] font-semibold text-smoke-2 hover:text-smoke"
              >
                Neturėsiu kupono
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setVoucherOpen(true)}
              className="text-[13.5px] font-semibold text-smoke-2 hover:text-volt underline underline-offset-4 decoration-dotted"
            >
              🎁 Turiu dovanų kuponą
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- Step 3 (party): Extras ---------------- */
function Check({ on }: { on: boolean }) {
  return (
    <span className={`grid h-5 w-5 flex-none place-items-center rounded-md border-2 text-volt-ink text-xs font-extrabold ${on ? "bg-volt border-volt" : "border-line-strong"}`}>{on ? "✓" : ""}</span>
  );
}

// „Papildomas laikas" čia nerodomas — jis keičia trukmę ir renkamas datos/laiko žingsnyje.
function StepExtras({ pkgId, partyExtras, setPartyExtras }: {
  pkgId: PartyPackageId; partyExtras: string[]; setPartyExtras: (a: string[]) => void;
}) {
  const bundleIds = PARTY_BUNDLE.extraIds as readonly string[];
  const bundleOn = hasPartyBundle(partyExtras);
  const regular = partyBundleRegularPrice(pkgId);
  const saving = Math.max(0, regular - PARTY_BUNDLE.price);
  const singles = PARTY_EXTRAS.filter((e) => bundleIds.includes(e.id));

  const toggle = (id: string) =>
    setPartyExtras(partyExtras.includes(id) ? partyExtras.filter((x) => x !== id) : [...partyExtras, id]);
  const toggleBundle = () =>
    setPartyExtras(
      bundleOn
        ? partyExtras.filter((x) => !bundleIds.includes(x))
        : [...partyExtras.filter((x) => !bundleIds.includes(x)), ...bundleIds],
    );

  // Paaiškinimai žmonėms, kurie nežino, kas yra VR MAX (tekstas pagal DUK).
  const explain: Record<string, string> = {
    vrmax: "Trumpesnės pauzės tarp VR sesijų, todėl šventės metu lieka daugiau laiko patiems žaidimams. Rekomenduojama, jei VR nori pažaisti ir suaugę, ir vaikai.",
    popcorn: "Šviežias popkornas — iškart sukuria kino vakaro nuotaiką.",
  };

  return (
    <div className="flex max-w-[600px] flex-col gap-3">
      {singles.map((e) => {
        const on = partyExtras.includes(e.id);
        return (
          <button
            key={e.id}
            type="button"
            onClick={() => toggle(e.id)}
            aria-pressed={on}
            style={{ padding: "16px 22px" }}
            className={`flex items-start gap-3 rounded-xl border text-left transition ${on ? "border-volt bg-volt/10" : "border-line bg-ink-card hover:border-line-strong"}`}
          >
            <span className="mt-0.5"><Check on={on} /></span>
            <span className="flex-1">
              <b className="text-[16px]">{e.id === "vrmax" ? "VR MAX — daugiau VR žaidimo" : e.name}</b>
              {MOST_CHOSEN_EXTRA_ID === e.id && (
                <span className="ml-2 rounded bg-volt/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-volt">Dažniausiai renkasi</span>
              )}
              <span className="mt-1 block text-[13px] leading-snug text-smoke">{explain[e.id] ?? e.desc}</span>
            </span>
            <span className="ml-3 pr-1 font-mono font-semibold whitespace-nowrap">+{extraPrice(e, pkgId)} €</span>
          </button>
        );
      })}

      <button
        type="button"
        onClick={toggleBundle}
        aria-pressed={bundleOn}
        style={{ padding: "16px 24px" }}
        className={`mt-1 flex items-center gap-3 rounded-2xl border-2 text-left transition ${bundleOn ? "border-volt bg-volt/10" : "border-volt/50 bg-ink-card hover:border-volt"}`}
      >
        <Check on={bundleOn} />
        <span className="flex-1">
          <b className="block text-[16px]">Imkite abu: VR MAX + popkornas</b>
          {saving > 0 && (
            <span className="mt-1 inline-block rounded bg-volt px-2 py-0.5 text-[11px] font-extrabold uppercase text-volt-ink">
              Sutaupote {saving} €
            </span>
          )}
        </span>
        <span className="ml-3 pr-1 text-right font-mono">
          <span className="block text-xs text-smoke-2 line-through">{regular} €</span>
          <span className="block text-lg font-bold text-volt">+{PARTY_BUNDLE.price} €</span>
        </span>
      </button>
    </div>
  );
}

/* ---------------- Step 4: Contact ---------------- */
type InviteUI = {
  want: boolean; setWant: (v: boolean) => void;
  langs: string[]; setLangs: (v: string[]) => void;
  name: string; setName: (v: string) => void;
  age: string; setAge: (v: string) => void;
  date: string | null; time: string | null; endTime: string | null; phone: string;
};

function StepContact({ name, setName, phone, setPhone, email, setEmail, note, setNote, touched, setTouched, isParty, invite, guests }: {
  guests: { players: number | null; setPlayers: (n: number | null) => void; max: number } | null;
  name: string; setName: (v: string) => void;
  phone: string; setPhone: (v: string) => void;
  email: string; setEmail: (v: string) => void;
  note: string; setNote: (v: string) => void;
  touched: { name: boolean; phone: boolean; email: boolean };
  setTouched: (t: { name: boolean; phone: boolean; email: boolean }) => void;
  isParty: boolean; invite: InviteUI;
}) {
  const nameOk = validName(name), phoneOk = validPhone(phone), emailOk = validEmail(email);
  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2 max-w-[560px]">
        <Field label="Vardas" value={name} onChange={setName}
          onBlur={() => name.trim() && setTouched({ ...touched, name: true })}
          error={touched.name && !nameOk ? "Įvesk vardą (bent 3 raidės)" : ""}
          ok={!!name && nameOk} placeholder="Vardenis" />
        <Field label="Telefonas" value={phone} onChange={setPhone}
          onBlur={() => phone.trim() && setTouched({ ...touched, phone: true })}
          error={touched.phone && !phoneOk ? "Netinkamas numeris (pvz. +370 612 34567)" : ""}
          ok={!!phone && phoneOk} placeholder="+370 6XX XXXXX" inputMode="tel" />
        <div className="sm:col-span-2">
          <Field label="El. paštas" value={email} onChange={setEmail}
            onBlur={() => email.trim() && setTouched({ ...touched, email: true })}
            error={touched.email && !emailOk ? "Netinkamas el. pašto formatas" : ""}
            ok={!!email && emailOk} placeholder="tu@pastas.lt" inputMode="email" />
          <p className="mt-1.5 text-[12px] text-smoke-2">
            Kartais atsiųsime asmeninį pasiūlymą ar priminimą. Atsisakyti galite bet kada laiške.
          </p>
        </div>
        {isParty && !invite.want && (
          <>
            <Field label="Kam švenčiame? Vardas (nebūtina)" value={invite.name} onChange={invite.setName}
              onBlur={() => {}} error="" ok={false} placeholder="Tomas" />
            <div>
              <label className="block font-mono text-[11px] uppercase tracking-wider text-smoke-2 mb-1.5">Kiek sukanka metų (nebūtina)</label>
              <input value={invite.age} onChange={(e) => invite.setAge(e.target.value.replace(/\D/g, "").slice(0, 2))}
                inputMode="numeric" placeholder="11"
                className="w-full rounded-xl border border-line bg-ink-card px-3.5 py-3 text-white focus:outline-none focus:border-volt" />
            </div>
          </>
        )}
        {guests && (
          <div className="sm:col-span-2 flex items-center justify-between rounded-xl border border-line bg-ink-card px-4 py-3">
            <div>
              <span className="block text-[14px] font-semibold text-white">Kiek svečių planuojate? <span className="font-normal text-smoke-2">(nebūtina)</span></span>
              <span className="block text-xs text-smoke-2">Iki {guests.max}. Minimalus VR žaidėjų amžius – 7 metai.</span>
            </div>
            <div className="flex items-center gap-3">
              <button type="button" aria-label="Mažiau svečių"
                onClick={() => guests.setPlayers(guests.players === null || guests.players <= 1 ? null : guests.players - 1)}
                disabled={guests.players === null}
                className="grid h-9 w-9 place-items-center rounded-full border border-line-strong text-xl leading-none hover:border-volt disabled:opacity-30 disabled:cursor-not-allowed">−</button>
              <span className="font-display text-2xl w-8 text-center">{guests.players ?? "—"}</span>
              <button type="button" aria-label="Daugiau svečių"
                onClick={() => guests.setPlayers(Math.min(guests.max, (guests.players ?? 0) + 1))}
                disabled={guests.players !== null && guests.players >= guests.max}
                className="grid h-9 w-9 place-items-center rounded-full border border-line-strong text-xl leading-none hover:border-volt disabled:opacity-30 disabled:cursor-not-allowed">+</button>
            </div>
          </div>
        )}
        <div className="sm:col-span-2">
          <label className="block font-mono text-[11px] uppercase tracking-wider text-smoke-2 mb-1.5">Pastabos (nebūtina)</label>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3}
            className="w-full rounded-xl border border-line bg-ink-card px-3.5 py-3 text-white focus:outline-none focus:border-volt" />
        </div>
      </div>

      {isParty && <InvitationBlock invite={invite} />}
    </div>
  );
}

/* ---- Gimtadienio kvietimas (nemokamas priedas, tik party) ---- */
const LANG_LABELS: Record<string, string> = { lt: "Lietuvių", ru: "Rusų", en: "Anglų" };

function InvitationBlock({ invite }: { invite: InviteUI }) {
  const ageNum = parseInt(invite.age, 10);
  const ageOk = validCelebrantAge(ageNum);
  const nameOk = invite.name.trim().length >= 1;

  return (
    <div className="mt-6 max-w-[560px] rounded-2xl border border-line bg-ink-card/60 p-4 sm:p-5">
      <label className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" checked={invite.want} onChange={(e) => invite.setWant(e.target.checked)}
          className="mt-1 h-4 w-4 accent-volt" />
        <span>
          <span className="block font-semibold text-white">Pridėti gimtadienio kvietimą svečiams</span>
          <span className="block text-[13px] text-smoke-2">Nemokamai. Po apmokėjimo el. paštu gausite <b>kvietimą</b> (PDF).</span>
        </span>
      </label>

      {invite.want && (
        <div className="mt-4 grid gap-4">
          <div>
            <label className="block font-mono text-[11px] uppercase tracking-wider text-smoke-2 mb-1.5">Kalba (galima kelias)</label>
            <div className="flex gap-2">
              {ALL_INVITATION_LANGS.map((v) => {
                const on = invite.langs.includes(v);
                return (
                  <button key={v} type="button"
                    onClick={() => {
                      const next = on ? invite.langs.filter((l) => l !== v) : [...invite.langs, v];
                      invite.setLangs(next.length ? next : invite.langs); // bent viena kalba
                    }}
                    className={`flex-1 rounded-xl border px-3 py-2.5 text-[13px] font-semibold transition-colors ${
                      on ? "border-volt bg-volt/10 text-white" : "border-line text-smoke hover:border-line-strong"
                    }`}>{LANG_LABELS[v]}</button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Jubiliato vardas" value={invite.name} onChange={invite.setName}
              onBlur={() => {}} error="" ok={nameOk} placeholder={invite.langs.length === 1 && invite.langs[0] === "ru" ? "Тимофей" : "Tomas"} />
            <div>
              <label className="block font-mono text-[11px] uppercase tracking-wider text-smoke-2 mb-1.5">Kiek sukanka metų</label>
              <input value={invite.age} onChange={(e) => invite.setAge(e.target.value.replace(/\D/g, "").slice(0, 2))}
                inputMode="numeric" placeholder="11"
                className={`w-full rounded-xl border bg-ink-card px-3.5 py-3 text-white focus:outline-none focus:border-volt ${
                  invite.age && !ageOk ? "border-genre-pink" : ageOk ? "border-genre-green/55" : "border-line"
                }`} />
              {invite.age && !ageOk && <p className="mt-1.5 text-[12.5px] font-semibold text-genre-pink">Įvesk amžių (1–99)</p>}
            </div>
          </div>

          <p className="text-[12.5px] text-smoke-2 leading-relaxed">
            Į kvietimą įrašysime: jubiliato vardą, {ageOk ? `${ageNum} m.` : "amžių"}, datą, laiką, vietą ir RSVP telefoną (jūsų nr.). Neoninis dizainas su VR žaidimo herojais.{invite.langs.length > 1 ? ` Gausite ${invite.langs.length} kvietimus (${invite.langs.map((l) => LANG_LABELS[l]).join(", ")}).` : ""}
          </p>
        </div>
      )}
    </div>
  );
}

function Field({ label, value, onChange, onBlur, error, ok, placeholder, inputMode }: {
  label: string; value: string; onChange: (v: string) => void; onBlur: () => void;
  error: string; ok: boolean; placeholder: string; inputMode?: "tel" | "email";
}) {
  return (
    <div>
      <label className="block font-mono text-[11px] uppercase tracking-wider text-smoke-2 mb-1.5">{label}</label>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
        inputMode={inputMode}
        autoComplete="off"
        className={`w-full rounded-xl border bg-ink-card px-3.5 py-3 text-white focus:outline-none focus:border-volt ${
          error ? "border-genre-pink" : ok ? "border-genre-green/55" : "border-line"
        }`}
      />
      {error && <p className="mt-1.5 text-[12.5px] font-semibold text-genre-pink">{error}</p>}
    </div>
  );
}

/* ---------------- Step 5: Payment ---------------- */
type VoucherUI = {
  input: string; setInput: (v: string) => void; applied: string | null;
  checking: boolean; msg: { ok: boolean; text: string } | null;
  apply: () => void; clear: () => void;
};
function StepPayment({ deposit, onlineDue, onSite, voucherDiscount, promoDiscount, error, agreed, setAgreed, voucher, promo }: {
  deposit: number; onlineDue: number; onSite: number; voucherDiscount: number; promoDiscount: number;
  error: string | null; agreed: boolean; setAgreed: (v: boolean) => void; voucher: VoucherUI; promo: VoucherUI;
}) {
  const totalDiscount = voucherDiscount + promoDiscount;
  const reduced = totalDiscount > 0 && onlineDue < deposit;
  return (
    <div>
      <div className="max-w-[560px]">
        <div className="flex items-center gap-3.5 rounded-xl border border-volt bg-ink-card px-4.5 py-4 mb-5">
          <span className="grid h-5 w-5 place-items-center rounded-full border-2 border-volt"><span className="h-2.5 w-2.5 rounded-full bg-volt" /></span>
          <span>
            <span className="block font-bold text-[15px]">Bankinė nuoroda</span>
            <span className="block text-xs text-smoke-2">Swedbank, SEB, Luminor, Revolut</span>
          </span>
          <span className="ml-auto font-mono text-[11px] text-smoke-2">Paysera</span>
        </div>

        {/* Kupono informacija (jei pritaikytas ankstesniame žingsnyje) — tik peržiūra */}
        {voucher.applied && (
          <div className="mb-4 flex items-center gap-3 rounded-xl border border-genre-green/55 bg-genre-green/10 px-4 py-3">
            <span className="text-genre-green">✓</span>
            <span className="flex-1 text-sm">
              <b className="font-mono">{voucher.applied}</b>
              <span className="block text-xs text-smoke-2">Kuponas pritaikytas: −{formatEur(voucherDiscount)} €</span>
            </span>
            <button type="button" onClick={voucher.clear} className="text-[12.5px] font-semibold text-smoke hover:text-genre-pink">Pašalinti</button>
          </div>
        )}

        {/* Nuolaidos kodas (loyalty / party thanks) — paslėptas jei jau pritaikytas dovanų kuponas */}
        {!voucher.applied && (
          <div className="mb-6">
            <label className="block font-mono text-[11px] uppercase tracking-wider text-smoke-2 mb-1.5">Nuolaidos kodas (nebūtina)</label>
            {promo.applied ? (
              <div className="flex items-center gap-3 rounded-xl border border-genre-green/55 bg-genre-green/10 px-4 py-3">
                <span className="text-genre-green">✓</span>
                <span className="flex-1 text-sm">
                  <b className="font-mono">{promo.applied}</b>
                  <span className="block text-xs text-smoke-2">Nuolaida: −{formatEur(promoDiscount)} €</span>
                </span>
                <button type="button" onClick={promo.clear} className="text-[12.5px] font-semibold text-smoke hover:text-genre-pink">Pašalinti</button>
              </div>
            ) : (
              <>
                <div className="flex gap-2">
                  <input
                    value={promo.input}
                    onChange={(e) => promo.setInput(e.target.value.toUpperCase())}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); promo.apply(); } }}
                    placeholder="SUGRIZK-XXXXXX arba ACIU-XXXXXX"
                    autoComplete="off"
                    className="flex-1 rounded-xl border border-line bg-ink-card px-3.5 py-3 font-mono text-white focus:outline-none focus:border-volt"
                  />
                  <button
                    type="button"
                    onClick={promo.apply}
                    disabled={promo.checking || !promo.input.trim()}
                    className="rounded-xl border border-line-strong px-4 py-3 text-sm font-bold hover:border-volt hover:text-volt disabled:opacity-40"
                  >
                    {promo.checking ? "…" : "Taikyti"}
                  </button>
                </div>
                {promo.msg && !promo.msg.ok && (
                  <p className="mt-1.5 text-[12.5px] font-semibold text-genre-pink">{promo.msg.text}</p>
                )}
              </>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-4 rounded-xl border border-volt/40 bg-volt/10 px-5 py-4.5">
          <div>
            <h4 className="font-display uppercase text-[15px]">{onlineDue > 0 ? "Mokėti dabar" : "Apmokėta kuponu"}</h4>
            <p className="text-sm text-smoke mt-1">
              {voucherDiscount > 0 && <>Kuponas −{formatEur(voucherDiscount)} € · </>}
              {promoDiscount > 0 && <>Nuolaida −{formatEur(promoDiscount)} € · </>}
              Likutis {formatEur(onSite)} € — vietoje
            </p>
          </div>
          <div className="text-right whitespace-nowrap">
            {reduced && <div className="font-mono text-sm text-smoke-2 line-through">{formatEur(deposit)} €</div>}
            <div className="font-display text-3xl">{formatEur(onlineDue)} €</div>
          </div>
        </div>

        <label className="mt-6 flex cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-volt"
          />
          <span className="text-smoke">
            Susipažinau su{" "}
            <a
              href="/taisykles"
              target="_blank"
              rel="noreferrer"
              className="font-semibold text-volt underline underline-offset-2 hover:opacity-80"
            >
              BALA VR taisyklėmis
            </a>{" "}
            ir su jomis sutinku.
          </span>
        </label>

        {error && <p className="mt-4 text-sm font-semibold text-genre-pink">{error}</p>}
      </div>
    </div>
  );
}

/* ---------------- Summary ---------------- */
function Summary({ phase, type, pkg, date, time, players, addons, partyExtras, rooms, total, voucherDiscount, promoDiscount, onlineDue, onSite }: {
  phase: Phase; type: BookingType | null; pkg: ReturnType<typeof getPartyPackage>;
  date: string | null; time: string | null; players: number;
  addons: string[]; partyExtras: string[]; rooms: number; total: number;
  voucherDiscount: number; promoDiscount: number; onlineDue: number; onSite: number;
}) {
  // Kambario kaina rodoma nuo tada, kai pasiekiama žaidėjų (ar vėlesnė) fazė.
  const reachedPlayers = phase === "players" || phase === "contact" || phase === "payment";
  const priceReady = !!type && (type === "room" || type === "game" ? reachedPlayers : !!pkg && !!date);
  const discount = type === "party" && date ? partyDiscount(date) : 0;
  const effectiveTotal = Math.max(0, total - voucherDiscount - promoDiscount);

  return (
    <aside className="rounded-2xl border border-line bg-ink-card p-5 lg:sticky lg:top-5">
      <h3 className="mb-4 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.14em] text-volt">
        <span className="h-1.5 w-1.5 rounded-full bg-volt" />
        Tavo rezervacija
      </h3>
      <div className="flex items-center gap-3 border-b border-line pb-4 mb-4">
        <div className="grid h-12 w-12 place-items-center rounded-xl bg-gradient-to-br from-neutral-700 to-black text-2xl ring-1 ring-inset ring-white/8">
          {type === "party" ? "🎂" : type === "game" ? "🎮" : "🥽"}
        </div>
        <div>
          <h4 className="font-display uppercase text-[15.5px] leading-tight text-white">
            {type === "party" ? (pkg ? `${pkg.name} šventė` : "Gimtadienio šventė") : type === "game" ? "VR veiksmo žaidimai" : "VR pabėgimo kambarys"}
          </h4>
          <span className="mt-0.5 block font-mono text-[11.5px] uppercase tracking-wide text-smoke-2">
            {type === "party" ? (pkg ? pkg.durationLabel : "Pasirink paketą") : type === "game" ? "3 žaidimai · ~45 min." : "Scenarijus — vietoje"}
          </span>
        </div>
      </div>
      <SumLine label="Data" value={date ? fmtDateGen(date) : "—"} />
      <SumLine label={type === "party" ? "Pradžia" : "Laikas"} value={time || "—"} />
      {priceReady ? (
        <>
          {(type === "room" || type === "game") && <SumLine label={`Žaidėjai · ${players} asm.`} value={`${formatEur(rooms)} €`} />}
          {type === "party" && pkg && (
            <>
              <SumLine label={`${pkg.name} šventė`} value={`${formatEur(pkg.price)} €`} />
              {discount > 0 && (
                <div className="mb-2 flex items-baseline justify-between gap-2.5 text-[13.5px] font-semibold text-volt">
                  <span>I–IV dienų nuolaida</span>
                  <span className="text-right font-mono tabular-nums">−{formatEur(discount)} €</span>
                </div>
              )}
              {PARTY_EXTRAS.filter((e) => partyExtras.includes(e.id)).map((e) => (
                <SumLine key={e.id} label={`+ ${e.name}`} value={`${extraPrice(e, pkg.id)} €`} muted />
              ))}
              {partyBundleSavings(partyExtras, pkg.id) > 0 && (
                <div className="mb-2 flex items-baseline justify-between gap-2.5 text-[13.5px] font-semibold text-volt">
                  <span>Komplekto nuolaida</span>
                  <span className="text-right font-mono tabular-nums">−{partyBundleSavings(partyExtras, pkg.id)} €</span>
                </div>
              )}
              <SumLine label="Įskaičiuota" value={`iki ${pkg.maxPlayers} žaidėjų`} muted />
            </>
          )}
          {type === "room" && addons.length > 0 && ADDONS.filter((a) => addons.includes(a.id)).map((a) => (
            <SumLine key={a.id} label={`+ ${a.name}`} value={`${a.price} €`} muted />
          ))}
          {voucherDiscount > 0 && <SumLine label="Kuponas" value={`−${formatEur(voucherDiscount)} €`} muted />}
          {promoDiscount > 0 && <SumLine label="Nuolaidos kodas" value={`−${formatEur(promoDiscount)} €`} muted />}
          <div className="mt-3 flex items-baseline justify-between border-t border-line pt-4">
            <span className="font-display text-[13px] uppercase tracking-wide text-smoke-2">Viso</span>
            <span className="flex items-baseline gap-2">
              {discount > 0 && (
                <span className="font-mono text-[14px] text-smoke-2 line-through tabular-nums">{formatEur(effectiveTotal + discount)} €</span>
              )}
              <span className="font-display text-[32px] leading-none text-white tabular-nums">{formatEur(effectiveTotal)} €</span>
            </span>
          </div>
          {discount > 0 && (
            <div className="mt-2.5 rounded-lg border border-volt/40 bg-volt/10 px-3 py-2 text-center text-[13px] font-bold uppercase tracking-wide text-volt">
              Sutaupote {formatEur(discount)} €
            </div>
          )}
          <div className="mt-3 rounded-lg border border-volt/20 bg-volt/[.05] px-3 py-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[11px] uppercase tracking-wide text-smoke-2">Avansas dabar</span>
              <span className="font-display text-[15px] text-volt tabular-nums">{formatEur(onlineDue)} €</span>
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="text-[11px] uppercase tracking-wide text-smoke-2">Likutis vietoje</span>
              <span className="font-mono text-[12.5px] text-smoke tabular-nums">{formatEur(onSite)} €</span>
            </div>
          </div>
        </>
      ) : type === "party" && pkg ? (
        // Paketas pasirinktas, data dar ne — rodom kainą iš karto (su I–IV nuolaida „nuo").
        <div className="mt-3 border-t border-line pt-4">
          <SumLine label="Įskaičiuota" value={`iki ${pkg.maxPlayers} žaidėjų`} muted />
          <div className="mt-2 flex items-baseline justify-between">
            <span className="font-display text-[13px] uppercase tracking-wide text-smoke-2">Kaina</span>
            <span className="flex items-baseline gap-2">
              {WEEKDAY_OFFER.active && (
                <span className="font-mono text-[14px] text-smoke-2 line-through tabular-nums">{formatEur(pkg.price)} €</span>
              )}
              <span className="font-display text-[28px] leading-none text-white tabular-nums">
                {WEEKDAY_OFFER.active ? "nuo " : ""}{formatEur(pkg.price - (WEEKDAY_OFFER.active ? PARTY_WEEKDAY_DISCOUNT_EUR : 0))} €
              </span>
            </span>
          </div>
          <p className="mt-2 text-[12px] text-smoke-2">Galutinė kaina — pasirinkus datą.</p>
        </div>
      ) : (
        <p className="mt-3 rounded-lg border border-dashed border-line-strong bg-ink-card/40 px-3 py-2.5 text-[12.5px] text-smoke-2">
          {!type ? "Pasirink, ką rezervuoji." : type === "party" ? "Pasirinkite paketą — kainą matysite iš karto." : "Kaina paaiškės pasirinkus žaidėjų skaičių."}
        </p>
      )}
    </aside>
  );
}

function SumLine({ label, value, muted = false }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="mb-2 flex items-baseline justify-between gap-2.5 text-[13.5px]">
      <span className={muted ? "text-smoke-2" : "text-smoke"}>{label}</span>
      <span className={`text-right font-mono font-semibold tabular-nums ${muted ? "text-smoke-2" : "text-white"}`}>{value}</span>
    </div>
  );
}

/* ---------------- Shared ---------------- */
// Žingsnio numeris rodomas žingsnių juostoje, todėl čia tik antraštė.
function StepHead({ title }: { title: string }) {
  return (
    <div className="mb-1">
      <h2 className="font-display text-3xl md:text-[38px] leading-[1.05] tracking-[-.01em] uppercase text-white">
        {title}
      </h2>
    </div>
  );
}

function fmtDateGen(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return `${d.getDate()} ${MONTHS_GEN[d.getMonth()]}, ${WD[d.getDay()]}`;
}

/** Prideda n minučių prie "HH:MM" laiko. Pvz. addMin("20:30", 5) -> "20:35". */
function addMin(hhmm: string, n: number): string {
  const [h, m] = hhmm.split(":").map(Number);
  const t = h * 60 + m + n;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}
