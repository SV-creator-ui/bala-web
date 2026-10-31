"use client";

/**
 * Mokyklos (klasės) šventės rezervacija — kalėdinis pasiūlymas mokykloms.
 * 4 žingsniai: Šventė (trukmė + mokiniai) → Laikas → Kontaktai → Apmokėjimas.
 * Grafikas, kaina ir avansas skaičiuojami tame pačiame serveryje kaip kitos
 * rezervacijos (POST /api/bookings, type = "school"); čia — tik rodymas.
 */
import { useEffect, useMemo, useState } from "react";
import { depositFor, toHHMM, toMin } from "@/lib/booking/config";
import { formatEur } from "@/lib/booking/pricing";
import {
  SCHOOL_PACKAGES, SCHOOL_MIN_PLAYERS, SCHOOL_MAX_PLAYERS,
  getSchoolPackage, schoolTotal, type SchoolPackageId,
} from "@/lib/booking/school";
import { isClosedHoliday } from "@/lib/booking/holidays";
import { validName, validPhone, validEmail } from "@/lib/booking/validation";
import { getAttributionForSubmit } from "@/lib/attribution";

type SlotStatus = { time: string; available: boolean };
type Phase = "package" | "date" | "contact" | "payment";
const PHASES: Phase[] = ["package", "date", "contact", "payment"];
const PHASE_LABEL: Record<Phase, string> = {
  package: "Šventė",
  date: "Laikas",
  contact: "Kontaktai",
  payment: "Apmokėjimas",
};

const MONTHS = ["Sausis","Vasaris","Kovas","Balandis","Gegužė","Birželis","Liepa","Rugpjūtis","Rugsėjis","Spalis","Lapkritis","Gruodis"];
const MONTHS_GEN = ["sausio","vasario","kovo","balandžio","gegužės","birželio","liepos","rugpjūčio","rugsėjo","spalio","lapkričio","gruodžio"];
const WD = ["Sekmadienis","Pirmadienis","Antradienis","Trečiadienis","Ketvirtadienis","Penktadienis","Šeštadienis"];

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function fmtDateLong(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return `${WD[d.getDay()]}, ${MONTHS_GEN[d.getMonth()]} ${d.getDate()} d.`;
}

const DEPOSIT = depositFor("school");
const DEFAULT_PLAYERS = 25;

export default function SchoolBookingFlow() {
  const today = useMemo(() => startOfDay(new Date()), []);
  const [viewMonth, setViewMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [step, setStep] = useState(1);
  const phase = PHASES[step - 1];

  const [pkgId, setPkgId] = useState<SchoolPackageId>("school_2h");
  const [players, setPlayers] = useState(DEFAULT_PLAYERS);
  const [date, setDate] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [slots, setSlots] = useState<SlotStatus[] | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [school, setSchool] = useState("");
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState({ name: false, phone: false, email: false, school: false });

  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pkg = getSchoolPackage(pkgId)!;
  const total = schoolTotal(pkg, players);
  const onSite = Math.max(0, total - DEPOSIT);
  const endTime = time ? toHHMM(toMin(time) + pkg.durationMin) : null;

  // Laisvi laikai pasirinktai datai ir trukmei (FAIL-CLOSED: klaida ≠ „nėra laikų").
  useEffect(() => {
    if (!date) return;
    const ctrl = new AbortController();
    const params = new URLSearchParams({ date, type: "school", pkg: pkgId });
    fetch(`/api/availability?${params.toString()}`, { signal: ctrl.signal })
      .then(async (r) => {
        const d = r.ok ? await r.json() : null;
        if (!Array.isArray(d?.slots)) throw new Error("bad");
        const list = d.slots as SlotStatus[];
        setSlots(list);
        setTime((t) => (t && list.some((s) => s.time === t && s.available) ? t : null));
      })
      .catch((err) => {
        if (ctrl.signal.aborted || err?.name === "AbortError") return;
        setSlotsError("Nepavyko patikrinti užimtumo. Bandykite dar kartą.");
        setTime(null);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setSlotsLoading(false);
      });
    return () => ctrl.abort();
  }, [date, pkgId, retry]);

  // Laikų sąrašą išvalom ir rodom „Kraunama…" iškart vartotojo veiksmo metu
  // (ne efekte), o efektas tik atsiunčia naujus duomenis.
  function reloadSlots() {
    setSlotsLoading(true);
    setSlots(null);
    setSlotsError(null);
  }

  const schoolOk = school.trim().length >= 3;

  function canProceed(): boolean {
    switch (phase) {
      case "package": return players >= SCHOOL_MIN_PLAYERS && players <= SCHOOL_MAX_PLAYERS;
      case "date": return !!(date && time) && !slotsError && slots !== null;
      case "contact": return validName(name) && validPhone(phone) && validEmail(email) && schoolOk;
      case "payment": return agreed;
    }
  }

  async function submit() {
    setSubmitting(true);
    setError(null);
    try {
      const fullNote = [`Mokykla/klasė: ${school.trim()}`, note.trim()].filter(Boolean).join(" · ").slice(0, 500);
      const res = await fetch("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "school", packageId: pkgId, date, time, players,
          name, phone, email, note: fullNote,
          attribution: getAttributionForSubmit(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Nepavyko sukurti rezervacijos");
      window.location.href = data.paymentUrl; // į Paysera apmokėjimą
    } catch (e) {
      setError(e instanceof Error ? e.message : "Įvyko klaida");
      setSubmitting(false);
    }
  }

  function next() {
    if (!canProceed()) return;
    if (step < PHASES.length) setStep(step + 1);
    else submit();
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function back() {
    if (step > 1) setStep(step - 1);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const head: Record<Phase, { title: string; intro: string }> = {
    package: {
      title: "Šventės trukmė ir mokiniai",
      intro: "Pasirinkite trukmę ir apytikslį mokinių skaičių. Instruktorius, arkadiniai žaidimai ir vaišių zona – jau įskaičiuota.",
    },
    date: {
      title: "Data ir laikas",
      intro: "Rodomi laikai, kai erdvė laisva visai jūsų šventei. Šventę galima pradėti nuo 9:00.",
    },
    contact: {
      title: "Kontaktai",
      intro: "Į šiuos duomenis atsiųsime rezervacijos patvirtinimą.",
    },
    payment: {
      title: "Avansas",
      intro: `Datą rezervuojame, kai gauname ${formatEur(DEPOSIT)} € avansinį mokėjimą. Likutis apmokamas iki šventės pradžios.`,
    },
  };

  const nextLabel = submitting
    ? "Palaukite…"
    : step === PHASES.length
    ? `Sumokėti ${formatEur(DEPOSIT)} € avansą ›`
    : "Toliau ›";
  const nextDisabled = !canProceed() || submitting;
  const disabledHint = !nextDisabled || submitting ? "" :
    phase === "date" ? (!date ? "Pasirinkite datą" : !time ? "Pasirinkite laiką" : "") :
    phase === "contact" ? "Užpildykite visus privalomus laukus" :
    phase === "payment" ? "Pažymėkite sutikimą su taisyklėmis" : "";

  return (
    <div>
      <Steps step={step} />

      <div className="mt-5">
        <h3 className="font-display text-2xl uppercase">{head[phase].title}</h3>
        <p className="mt-2 max-w-[64ch] text-sm text-smoke">{head[phase].intro}</p>
      </div>

      <div className="mt-6 grid gap-7 lg:grid-cols-[1fr_320px] items-start">
        <div>
          {phase === "package" && (
            <div className="flex flex-col gap-6">
              <div className="grid gap-3 sm:grid-cols-2">
                {SCHOOL_PACKAGES.map((p) => {
                  const on = p.id === pkgId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => { if (p.id !== pkgId) { setPkgId(p.id); setTime(null); if (date) reloadSlots(); } }}
                      style={{ padding: "20px 22px" }}
                      className={`rounded-2xl border text-left transition ${on ? "border-volt bg-volt/10" : "border-line bg-ink-card hover:border-line-strong"}`}
                    >
                      <span className="block font-display text-xl uppercase">{p.name}</span>
                      <span className="mt-2 block text-3xl font-extrabold text-volt">{p.pricePerPlayer} € <span className="text-base font-semibold text-white">/ žaidėjui</span></span>
                      <span className="mt-1 block text-sm text-smoke">Mažiausia šventės suma – {p.minTotal} €</span>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-2xl border border-line bg-ink-card px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <b className="text-[15px]">Mokinių skaičius</b>
                    <span className="block text-xs text-smoke-2">Apytiksliai – tikslų skaičių galėsite patikslinti vėliau. Iki {SCHOOL_MAX_PLAYERS}.</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <button type="button" aria-label="Mažiau" onClick={() => setPlayers((n) => Math.max(SCHOOL_MIN_PLAYERS, n - 1))}
                      className="grid h-10 w-10 place-items-center rounded-xl border border-line-strong text-xl font-bold hover:border-volt">−</button>
                    <span className="w-10 text-center text-2xl font-extrabold tabular-nums">{players}</span>
                    <button type="button" aria-label="Daugiau" onClick={() => setPlayers((n) => Math.min(SCHOOL_MAX_PLAYERS, n + 1))}
                      className="grid h-10 w-10 place-items-center rounded-xl border border-line-strong text-xl font-bold hover:border-volt">+</button>
                  </div>
                </div>
              </div>
              <p className="text-xs text-smoke-2">VR žaidimai skirti žaidėjams nuo 8 metų. Lydintys mokytojai ir tėvai – nemokamai.</p>
            </div>
          )}

          {phase === "date" && (
            <div className="grid gap-6 sm:grid-cols-2">
              <Calendar today={today} viewMonth={viewMonth} setViewMonth={setViewMonth} date={date}
                setDate={(d) => { if (d !== date) { setDate(d); setTime(null); reloadSlots(); } }} />
              <div>
                <div className="mb-3 flex items-baseline justify-between gap-2">
                  <h4 className="font-display uppercase text-base text-white">Laisvi laikai</h4>
                  {date && <span className="font-mono text-[11px] uppercase tracking-wide text-smoke-2">{fmtDateLong(date)}</span>}
                </div>
                {!date && (
                  <p className="rounded-xl border border-dashed border-line-strong bg-ink-card/40 px-4 py-4 text-[13.5px] text-smoke">
                    Kalendoriuje pažymėkite pageidaujamą datą.
                  </p>
                )}
                {date && slotsLoading && (
                  <p className="flex items-center gap-2 text-smoke text-sm">
                    <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-volt" /> Kraunama…
                  </p>
                )}
                {date && !slotsLoading && slotsError && (
                  <div className="rounded-lg border border-genre-pink/50 bg-genre-pink/[.08] px-3 py-3 text-sm">
                    <p className="mb-2">{slotsError}</p>
                    <button type="button" onClick={() => { reloadSlots(); setRetry((n) => n + 1); }}
                      className="rounded-lg border border-genre-pink px-3 py-1.5 text-[13px] font-semibold text-genre-pink hover:bg-genre-pink/10">
                      Bandyti dar kartą
                    </button>
                  </div>
                )}
                {date && !slotsLoading && !slotsError && slots && (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      {slots.map((s) => (
                        <button
                          key={s.time}
                          onClick={() => s.available && setTime(s.time)}
                          disabled={!s.available}
                          className={`rounded-lg border py-2.5 text-sm font-semibold transition ${
                            time === s.time
                              ? "border-volt bg-volt text-volt-ink"
                              : s.available
                              ? "border-line bg-ink-card text-white hover:border-volt hover:bg-volt/5"
                              : "border-line opacity-30 line-through cursor-not-allowed"
                          }`}
                        >
                          {s.time}
                        </button>
                      ))}
                    </div>
                    {slots.every((s) => !s.available) && (
                      <p className="mt-3 rounded-lg border border-line bg-ink-card/60 px-3 py-2.5 text-sm text-smoke">
                        Šią dieną laisvo laiko visai šventei nėra. Pasirinkite kitą dieną.
                      </p>
                    )}
                  </>
                )}
                {time && endTime && (
                  <p className="mt-4 rounded-lg border border-volt/25 bg-volt/[.05] px-3 py-2.5 text-[12.5px] leading-[1.5] text-smoke">
                    Šventė <b className="text-white">{time}–{endTime}</b>. Atvykti galima 10 min. anksčiau. Išvykti iki <b className="text-white">{endTime.replace(":", ".")} val.</b>
                  </p>
                )}
              </div>
            </div>
          )}

          {phase === "contact" && (
            <div className="grid gap-4">
              <Field label="Mokykla ir klasė *" value={school} onChange={setSchool} placeholder="pvz. Gedminų progimnazija, 3b klasė"
                onBlur={() => setTouched((t) => ({ ...t, school: true }))} error={touched.school && !schoolOk ? "Nurodykite mokyklą ir klasę" : ""} />
              <Field label="Kontaktinis asmuo (vardas, pavardė) *" value={name} onChange={setName} placeholder="Vardenis Pavardenis"
                onBlur={() => setTouched((t) => ({ ...t, name: true }))} error={touched.name && !validName(name) ? "Įveskite vardą" : ""} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Telefonas *" value={phone} onChange={setPhone} placeholder="+370 6xx xxxxx" inputMode="tel"
                  onBlur={() => setTouched((t) => ({ ...t, phone: true }))} error={touched.phone && !validPhone(phone) ? "Netinkamas telefono numeris" : ""} />
                <Field label="El. paštas *" value={email} onChange={setEmail} placeholder="vardas@mokykla.lt" inputMode="email"
                  onBlur={() => setTouched((t) => ({ ...t, email: true }))} error={touched.email && !validEmail(email) ? "Netinkamas el. paštas" : ""} />
              </div>
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-semibold text-smoke">Pastabos (nebūtina)</span>
                <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={400}
                  placeholder="Pvz. mokinių amžius, pageidavimai vaišėms"
                  className="w-full rounded-xl border border-line bg-ink-card px-4 py-3 text-white placeholder:text-smoke-2 focus:border-volt focus:outline-none" />
              </label>
            </div>
          )}

          {phase === "payment" && (
            <div className="flex flex-col gap-4">
              <div className="rounded-2xl border border-line bg-ink-card px-5 py-4 text-sm leading-[1.6] text-smoke">
                <p>Dabar sumokate <b className="text-white">{formatEur(DEPOSIT)} € avansą</b> – juo patvirtinama jūsų datos rezervacija.</p>
                <p className="mt-1">Likutis ({formatEur(onSite)} €, pagal galutinį mokinių skaičių) apmokamas iki šventės pradžios.</p>
              </div>
              <label className="flex items-start gap-3 cursor-pointer">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 h-5 w-5 accent-[var(--color-volt)]" />
                <span className="text-sm text-smoke">
                  Susipažinau su <a href="/taisykles" target="_blank" rel="noreferrer" className="font-semibold text-volt underline">BALA VR taisyklėmis</a> ir su jomis sutinku.
                </span>
              </label>
              {error && <p className="rounded-lg border border-genre-pink/50 bg-genre-pink/[.08] px-3 py-2.5 text-sm">{error}</p>}
            </div>
          )}
        </div>

        <div className="lg:sticky lg:top-6 flex flex-col gap-4">
          <div className="rounded-2xl border border-line bg-ink-card p-5">
            <h4 className="font-display uppercase text-base mb-3">Jūsų šventė</h4>
            <SumLine k="Trukmė" v={pkg.name.replace("Šventė ", "")} />
            <SumLine k="Mokiniai" v={`${players}`} />
            {date && <SumLine k="Data" v={fmtDateLong(date)} />}
            {time && endTime && <SumLine k="Laikas" v={`${time}–${endTime}`} />}
            <div className="my-3 border-t border-line" />
            <SumLine k={`${players} × ${pkg.pricePerPlayer} €`} v={`${formatEur(players * pkg.pricePerPlayer)} €`} muted />
            {total > players * pkg.pricePerPlayer && <SumLine k="Mažiausia suma" v={`${formatEur(total)} €`} muted />}
            <SumLine k="Šventės kaina" v={`${formatEur(total)} €`} />
            <div className="mt-3 rounded-xl bg-volt/10 px-3 py-2.5">
              <SumLine k="Avansas dabar" v={`${formatEur(DEPOSIT)} €`} strong />
              <SumLine k="Likutis iki šventės" v={`${formatEur(onSite)} €`} muted />
            </div>
          </div>

          <div className="hidden lg:flex flex-col gap-2">
            <button onClick={next} disabled={nextDisabled} style={{ padding: "16px 24px" }}
              className="w-full rounded-2xl bg-volt text-volt-ink font-extrabold text-[18px] transition hover:-translate-y-0.5 disabled:opacity-60 disabled:translate-y-0 disabled:cursor-not-allowed">
              {nextLabel}
            </button>
            {disabledHint && <p className="text-center text-[13px] text-smoke">{disabledHint}</p>}
            <button onClick={back} className={`text-smoke hover:text-white font-bold text-[15px] py-1 ${step === 1 ? "hidden" : ""}`}>‹ Atgal</button>
          </div>
        </div>
      </div>

      {/* Mobili navigacija */}
      <div className="lg:hidden sticky bottom-0 z-20 -mx-5 mt-6 border-t border-line bg-ink/95 backdrop-blur px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {disabledHint && <p className="mb-2 text-center text-[13px] text-smoke">{disabledHint}</p>}
        <div className="flex items-center justify-between gap-3">
          <button onClick={back} style={{ padding: "12px 4px" }} className={`text-smoke hover:text-white font-bold text-[16px] ${step === 1 ? "invisible" : ""}`}>‹ Atgal</button>
          <button onClick={next} disabled={nextDisabled} style={{ padding: "14px 28px" }}
            className="flex-1 max-w-[260px] rounded-2xl bg-volt text-volt-ink font-extrabold text-[16px] transition disabled:opacity-60 disabled:cursor-not-allowed">
            {nextLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function Steps({ step }: { step: number }) {
  return (
    <ol role="list" aria-label="Rezervacijos žingsniai" className="flex flex-wrap items-center gap-x-2 gap-y-3">
      {PHASES.map((p, i) => {
        const n = i + 1;
        const state = n < step ? "done" : n === step ? "now" : "todo";
        return (
          <li key={p} className="flex items-center gap-2">
            <span className={`grid h-7 w-7 place-items-center rounded-full text-[13px] font-extrabold ${
              state === "todo" ? "border border-line-strong text-smoke-2" : "bg-volt text-volt-ink"}`}>
              {state === "done" ? "✓" : n}
            </span>
            <span className={`text-[13px] font-semibold ${state === "now" ? "text-white" : "text-smoke-2"}`}>{PHASE_LABEL[p]}</span>
            {n < PHASES.length && <span className="mx-1 h-px w-6 bg-line" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}

function Calendar({ today, viewMonth, setViewMonth, date, setDate }: {
  today: Date; viewMonth: Date; setViewMonth: (d: Date) => void;
  date: string | null; setDate: (d: string) => void;
}) {
  const y = viewMonth.getFullYear();
  const m = viewMonth.getMonth();
  const startDow = (new Date(y, m, 1).getDay() + 6) % 7; // Pr = 0
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const prevDisabled = y === today.getFullYear() && m <= today.getMonth();
  const cells: (number | null)[] = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  return (
    <div className="rounded-2xl border border-line bg-ink-card p-4">
      <div className="flex items-center justify-between mb-3">
        <button onClick={() => setViewMonth(new Date(y, m - 1, 1))} disabled={prevDisabled} aria-label="Ankstesnis mėnuo"
          className="grid h-8 w-8 place-items-center rounded-lg border border-line hover:border-volt disabled:opacity-30 disabled:cursor-not-allowed">‹</button>
        <span className="font-display uppercase text-base">{MONTHS[m]} {y}</span>
        <button onClick={() => setViewMonth(new Date(y, m + 1, 1))} aria-label="Kitas mėnuo"
          className="grid h-8 w-8 place-items-center rounded-lg border border-line hover:border-volt">›</button>
      </div>
      <div className="grid grid-cols-7 gap-1 mb-1.5">
        {["Pr","An","Tr","Kt","Pn","Št","Sk"].map((d) => (
          <span key={d} className="text-center text-[10px] font-mono text-smoke-2">{d}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((d, i) => {
          if (d === null) return <span key={`e${i}`} />;
          const cellDate = new Date(y, m, d);
          const iso = ymd(cellDate);
          const closed = isClosedHoliday(iso);
          const disabled = startOfDay(cellDate) < today || closed;
          const selected = date === iso;
          return (
            <button key={d} onClick={() => setDate(iso)} disabled={disabled}
              title={closed ? "Kalėdos — uždaryta" : undefined}
              className={`flex aspect-square items-center justify-center rounded-lg text-sm font-semibold transition ${
                selected ? "bg-volt text-volt-ink"
                : disabled ? `text-smoke-2 opacity-35 cursor-not-allowed ${closed ? "line-through" : ""}`
                : "hover:bg-white/5"}`}>
              {d}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Field({ label, value, onChange, onBlur, error, placeholder, inputMode }: {
  label: string; value: string; onChange: (v: string) => void; onBlur?: () => void;
  error?: string; placeholder?: string; inputMode?: "tel" | "email" | "text";
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-semibold text-smoke">{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} placeholder={placeholder} inputMode={inputMode}
        className={`w-full rounded-xl border bg-ink-card px-4 py-3 text-white placeholder:text-smoke-2 focus:outline-none ${error ? "border-genre-pink" : "border-line focus:border-volt"}`} />
      {error && <span className="mt-1 block text-xs text-genre-pink">{error}</span>}
    </label>
  );
}

function SumLine({ k, v, muted = false, strong = false }: { k: string; v: string; muted?: boolean; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <span className={`text-[13px] ${muted ? "text-smoke-2" : "text-smoke"}`}>{k}</span>
      <span className={`text-right font-semibold ${strong ? "text-volt text-[17px]" : muted ? "text-smoke text-[13px]" : "text-white text-[14px]"}`}>{v}</span>
    </div>
  );
}
