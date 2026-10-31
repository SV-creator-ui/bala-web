import type { Metadata } from "next";
import Nav from "@/components/bala/Nav";
import Footer from "@/components/bala/Footer";
import BookingFlow from "@/components/booking/BookingFlow";
import HalloweenPromo, { isHalloweenPromoActive } from "@/components/booking/HalloweenPromo";

// Kas valandą perkuriama, kad Helovyno blokas dingtų pasibaigus akcijai.
export const revalidate = 3600;

export const metadata: Metadata = {
  title: "Rezervacija — BALA VR pabėgimo kambariai Klaipėdoje",
  description:
    "Rezervuok VR pabėgimo kambario laiką BALA VR Klaipėdoje. Pasirink laiką, žaidėjų skaičių ir sumokėk avansą internetu.",
  alternates: { canonical: "/rezervacija" },
};

export default async function Page() {
  const showHalloween = isHalloweenPromoActive();
  return (
    <>
      <Nav />
      <main className="mx-auto max-w-[1100px] px-5 pt-28 md:pt-36 pb-12 md:pb-16">
        <header className="mb-8">
          <h1 className="font-display text-4xl md:text-5xl uppercase">
            Rezervacija
          </h1>
        </header>
        {showHalloween && <HalloweenPromo />}
        <BookingFlow initialType="room" />
      </main>
      <Footer />
    </>
  );
}
