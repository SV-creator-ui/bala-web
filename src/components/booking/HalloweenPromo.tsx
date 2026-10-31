import DeferredVideo from "@/components/shared/DeferredVideo";

/** Helovyno NEKLYK akcijos pabaiga (imtinai iki 11-02 23:59 Lietuvos laiku). */
const HALLOWEEN_PROMO_END = Date.parse("2026-11-03T00:00:00+02:00");

export function isHalloweenPromoActive(): boolean {
  return Date.now() < HALLOWEEN_PROMO_END;
}

const HIGHLIGHTS = [
  "🧩 Užduotys, kurias įveiksite tik visa komanda kartu",
  "👻 Netikėti išgąsčiai, monstrai, vaiduokliai, zombiai ir didysis finalas",
  "🔁 Kaskart kitaip – išgąsčiai nenuspėjami, o rezultatą galima pagerinti",
];

const FACTS = ["30–40 min.", "Iki 6 žaidėjų komandoje", "Nuo 13 m.", "Nuo 20 €/asm."];

/**
 * Helovyno NEKLYK informacinis blokas virš rezervacijos kalendoriaus.
 * Meta reklamos veda į /rezervacija — be šio bloko žmogus nemato, kas yra NEKLYK.
 */
export default function HalloweenPromo() {
  return (
    <section
      aria-labelledby="neklyk-title"
      className="mb-10 overflow-hidden rounded-2xl border border-line-strong bg-ink-card"
    >
      <div className="grid gap-5 p-4 md:grid-cols-[240px_1fr] md:gap-8 md:p-6">
        <div className="flex gap-4 md:block">
          <div className="relative aspect-[4/5] w-[120px] shrink-0 overflow-hidden rounded-xl md:w-full">
            <DeferredVideo
              src="/ads/neklyk/neklyk-4x5.mp4"
              poster="/ads/neklyk/neklyk-4x5-poster.jpg"
              alt="NEKLYK – Helovyno VR patirtis BALA VR"
              className="h-full w-full object-cover"
            />
          </div>
          <div className="md:hidden">
            <p className="text-[11px] font-bold uppercase tracking-wide text-volt">
              🎃 Helovynas · iki 11-02
            </p>
            <h2 className="mt-1 font-display text-3xl uppercase leading-none text-[#e8101a]">
              Neklyk
            </h2>
            <p className="mt-2 text-sm leading-snug text-smoke">
              Nauja VR patirtis, kurioje reikia ir pagalvoti.
            </p>
          </div>
        </div>

        <div>
          <div className="hidden md:block">
            <p className="text-xs font-bold uppercase tracking-wide text-volt">
              🎃 Helovynas · iki 11-02
            </p>
            <h2
              id="neklyk-title"
              className="mt-1 font-display text-5xl uppercase leading-none text-[#e8101a]"
            >
              Neklyk
            </h2>
            <p className="mt-2 text-lg text-white">
              Nauja VR patirtis, kurioje reikia ir pagalvoti.
            </p>
          </div>

          <p className="mt-0 text-[15px] leading-relaxed text-smoke md:mt-4">
            <b className="text-white">Kuo garsiau klyksi, tuo daugiau taškų prarandi.</b>{" "}
            Žaidimas matuoja jūsų balsą, o taškų netenkate ir užsidengę akis ar paspaudę
            panikos mygtuką. Pabaigoje paaiškėja, kas komandoje klykė garsiausiai.
          </p>

          <ul className="mt-3 space-y-1.5 text-[15px] leading-snug text-smoke">
            {HIGHLIGHTS.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>

          <p className="mt-3 text-[15px] text-smoke">
            Kas tiksliai laukia – sužinosit tik užsidėję VR akinius.
          </p>

          <ul className="mt-4 flex flex-wrap gap-2">
            {FACTS.map((f) => (
              <li
                key={f}
                className="rounded-full border border-line-strong px-3 py-1 text-[13px] font-bold text-white"
              >
                {f}
              </li>
            ))}
          </ul>

          <p className="mt-4 rounded-xl bg-volt/10 px-4 py-3 text-[15px] text-white">
            🍿 <b>Helovyno proga – po apsilankymo vaišiname popkornu.</b>
          </p>

          <p className="mt-3 text-sm text-smoke-2">
            Rezervuok laiką žemiau, o atvykęs pasakyk, kad nori žaisti NEKLYK.
          </p>
        </div>
      </div>
    </section>
  );
}
