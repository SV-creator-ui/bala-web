import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { BUSINESS } from "@/lib/bala-data";
import SchoolBookingFlow from "@/components/booking/SchoolBookingFlow";

// NEVIEŠAS puslapis: pasiekiamas tik per nuorodą iš kalėdinio pasiūlymo laiško
// mokykloms. Neindeksuojamas, nėra sitemap'e ir niekur svetainėje nesusietas.
export const metadata: Metadata = {
  title: "Kalėdinė klasės šventė — rezervacija",
  description: "Rezervuokite kalėdinę klasės šventę BALA VR erdvėje Klaipėdoje.",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <div className="kaledos-theme min-h-[100svh] flex flex-col">
      <header className="mx-auto w-full max-w-[1100px] px-6 md:px-10 pt-7 pb-2 flex items-center justify-between gap-4">
        <Link href="/" aria-label="BALA VR">
          <Image src="/assets/logo-bala-vr-dark.png" alt="BALA VR – virtualios realybės erdvė" width={1048} height={313} className="h-[42px] w-auto" priority />
        </Link>
        <a href={BUSINESS.phoneHref} className="text-sm font-bold text-white hover:text-volt transition-colors">
          {BUSINESS.phoneDisplay}
        </a>
      </header>

      <main className="mx-auto w-full max-w-[1100px] px-6 md:px-10 pt-8 md:pt-12 pb-12 md:pb-16">
        <header className="mb-10 grid items-center gap-8 md:grid-cols-[1fr_340px]">
          <div>
            <p className="mb-3 text-xs font-extrabold uppercase tracking-[0.16em] text-volt">🎄 Kalėdinis pasiūlymas mokykloms</p>
            <h1 className="font-display text-4xl md:text-6xl uppercase leading-[1.02]">
              Klasės šventės <span className="text-volt">rezervacija</span>
            </h1>
            <p className="mt-4 max-w-[52ch] text-[15px] leading-relaxed text-smoke">
              2 valandos VR nuotykių, arkadinių žaidimų ir šventinių vaišių. Visa 220 m² erdvė – tik jūsų klasei.
            </p>
            <div className="kaledos-gift mt-5">
              <span className="kaledos-gift-ic" aria-hidden>🎁</span>
              <span>Užsakius iki lapkričio 14 d. – <b>popkornas visai klasei dovanų!</b></span>
            </div>
          </div>
          <Image
            src="/mokykloms/kaledos-klase.webp"
            alt="Klasė Bala VR erdvėje"
            width={1100}
            height={825}
            className="kaledos-photo hidden md:block w-full h-auto"
            priority
          />
        </header>
        <SchoolBookingFlow />
      </main>

      <footer className="mt-auto border-t border-line">
        <div className="mx-auto max-w-[1100px] px-6 md:px-10 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-smoke-2">
          <span>© {new Date().getFullYear()} BALA VR · Pajūrio g. 5B, Klaipėda</span>
          <div className="flex items-center gap-4">
            <a href="/taisykles" className="font-semibold text-smoke hover:text-volt transition-colors">Taisyklės</a>
            <a href={BUSINESS.phoneHref} className="font-semibold text-smoke hover:text-volt transition-colors">{BUSINESS.phoneDisplay}</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
