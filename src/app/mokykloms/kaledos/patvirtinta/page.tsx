/**
 * Grįžimo iš Paysera puslapis (klasės šventė). Patikrina rezervaciją pagal ref,
 * atnaujina būseną (jei webhook dar nespėjo) ir parodo rezultatą.
 */
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { BUSINESS } from "@/lib/bala-data";
import { formatEur } from "@/lib/booking/pricing";
import { toHHMM, toMin } from "@/lib/booking/config";
import { getSchoolPackage } from "@/lib/booking/school";
import { resolveBooking, resolveByRef, readConfirmParams } from "@/lib/booking/confirm";
import { googleCalendarRenderUrl } from "@/lib/booking/calendar-link";
import BookingConversionTracker from "@/components/booking/BookingConversionTracker";
import PendingAutoRefresh from "@/components/booking/PendingAutoRefresh";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Rezervacija patvirtinta — klasės šventė",
  robots: { index: false, follow: false },
};

const MONTHS = ["sausio","vasario","kovo","balandžio","gegužės","birželio","liepos","rugpjūčio","rugsėjo","spalio","lapkričio","gruodžio"];
function fmtDate(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return `${d.getFullYear()} m. ${MONTHS[d.getMonth()]} ${d.getDate()} d.`;
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const { token, ref } = readConfirmParams(sp);
  const { status, booking } = token ? await resolveBooking(token) : await resolveByRef(ref);
  const pkg = booking ? getSchoolPackage(booking.package_id ?? "") : undefined;
  const endTime = booking && pkg ? toHHMM(toMin(booking.time) + pkg.durationMin) : null;
  const onSite = booking ? Math.max(0, Number(booking.total_eur) - Number(booking.deposit_eur)) : 0;

  return (
    <div className="kaledos-theme min-h-[100svh] flex flex-col">
      <header className="mx-auto w-full max-w-[1100px] px-6 md:px-10 pt-7 pb-2 flex items-center justify-between gap-4">
        <Link href="/" aria-label="BALA VR">
          <Image src="/assets/logo-bala-vr-dark.png" alt="BALA VR – virtualios realybės erdvė" width={1048} height={313} className="h-[42px] w-auto" priority />
        </Link>
      </header>

      <main className="flex-1 flex items-center justify-center px-5 py-16">
        <div className="w-full max-w-[520px]">
          {status === "paid" && booking && (
            <div className="text-center">
              <BookingConversionTracker
                transactionId={booking.merchant_reference}
                value={Number(booking.deposit_eur)}
                adsValue={Number(booking.total_eur)}
                email={booking.customer_email}
              />
              <div className="mx-auto mb-6 grid h-20 w-20 place-items-center rounded-full bg-volt text-volt-ink text-4xl font-extrabold">✓</div>
              <h1 className="font-display text-4xl uppercase mb-2">Data rezervuota!</h1>
              <p className="text-smoke mb-8">Patvirtinimą išsiuntėme el. paštu <b className="text-white">{booking.customer_email}</b>. Iki pasimatymo kalėdinėje šventėje!</p>

              <div className="rounded-2xl border border-line bg-ink-card text-left overflow-hidden">
                <div className="flex items-center justify-between bg-volt text-volt-ink px-6 py-4">
                  <span className="font-bold tracking-wide">BALA · KLASĖS ŠVENTĖ</span>
                  <span className="font-mono text-sm">{booking.merchant_reference}</span>
                </div>
                <div className="grid grid-cols-2 gap-4 px-6 py-5">
                  <Item k="Data" v={fmtDate(booking.date)} full />
                  <Item k="Laikas" v={endTime ? `${booking.time}–${endTime}` : booking.time} />
                  <Item k="Mokiniai" v={`${booking.players}`} />
                  <Item k="Sumokėtas avansas" v={`${formatEur(Number(booking.deposit_eur))} €`} />
                  <Item k="Likutis iki šventės" v={`${formatEur(onSite)} €`} />
                </div>
                <div className="border-t border-dashed border-line px-6 py-4 text-sm text-smoke">
                  📍 BALA VR, Pajūrio g. 5B, Klaipėda (PC 2 aukštas) · atvykti galima 10 min. anksčiau{endTime ? `, išvykti iki ${endTime.replace(":", ".")} val.` : ""}
                </div>
              </div>

              <a
                href={googleCalendarRenderUrl(booking)}
                target="_blank"
                rel="noreferrer"
                className="mt-5 inline-flex items-center gap-2 rounded-full border border-line-strong px-5 py-2.5 text-sm font-semibold hover:border-volt hover:text-volt"
              >
                📅 Pridėti į Google kalendorių
              </a>
            </div>
          )}

          {status === "pending" && booking && (
            <div className="text-center">
              <div className="mx-auto mb-6 grid h-20 w-20 place-items-center rounded-full border-2 border-volt text-volt text-3xl">⏳</div>
              <h1 className="font-display text-3xl uppercase mb-2">Laukiama apmokėjimo</h1>
              <p className="text-smoke mb-8">Jūsų mokėjimas dar apdorojamas. Kai tik jis patvirtinamas, gausite el. laišką. Jei apmokėjote — palaukite kelias minutes.</p>
              <PendingAutoRefresh />
            </div>
          )}

          {status === "error" && (
            <div className="text-center">
              <div className="mx-auto mb-6 grid h-20 w-20 place-items-center rounded-full border-2 border-genre-pink text-genre-pink text-3xl">!</div>
              <h1 className="font-display text-3xl uppercase mb-2">Nepavyko rasti rezervacijos</h1>
              <p className="text-smoke mb-8">Jei apmokėjote, bet matote šį pranešimą — susisiekite su mumis, ir viską sutvarkysime.</p>
              <Link href="/mokykloms/kaledos" className="inline-flex rounded-full bg-volt text-volt-ink font-bold px-6 py-3">Bandyti dar kartą</Link>
            </div>
          )}
        </div>
      </main>

      <footer className="mt-auto border-t border-line">
        <div className="mx-auto max-w-[1100px] px-6 md:px-10 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-smoke-2">
          <span>© {new Date().getFullYear()} BALA VR · Pajūrio g. 5B, Klaipėda</span>
          <a href={BUSINESS.phoneHref} className="font-semibold text-smoke hover:text-volt transition-colors">
            {BUSINESS.phoneDisplay}
          </a>
        </div>
      </footer>
    </div>
  );
}

function Item({ k, v, full = false }: { k: string; v: string; full?: boolean }) {
  return (
    <div className={full ? "col-span-2" : ""}>
      <div className="font-mono text-[10.5px] uppercase tracking-wider text-smoke-2">{k}</div>
      <div className="text-base font-semibold mt-0.5">{v}</div>
    </div>
  );
}
