/**
 * Viešų pasiūlymų (nuolaidų) VIENAS TIESOS ŠALTINIS rodymui svetainėje:
 * juosta viršuje, hero ženkliukas, kainų kortelės, apatinė skatinimo juosta.
 * Pati suma imama iš packages.ts (ta pati, kuri taikoma skaičiuojant kainą),
 * todėl tekstai niekada nesiskirs nuo tikros nuolaidos.
 *
 * Išjungti visur vienu kartu: `active: false`.
 */
import { PARTY_PACKAGES, PARTY_WEEKDAY_DISCOUNT_EUR } from "./booking/packages";

const amount = PARTY_WEEKDAY_DISCOUNT_EUR;

export const WEEKDAY_OFFER = {
  /** Keiskite id, kai keičiasi pasiūlymas — juosta vėl parodoma tiems, kas ją buvo uždarę. */
  id: "party-weekday-eur20",
  active: true,
  amountEur: amount,
  /** „−20 €" — vienodas užrašas visur */
  amountLabel: `−${amount} €`,
  /** Pilnas užrašas — vienodas visur (juosta, hero, apatinis blokas) */
  label: `−${amount} € NUOLAIDA I–IV dieniais`,
  /** Trumpas užrašas kainų kortelėje */
  cardLabel: `−${amount} € NUOLAIDA`,
  daysLabel: "I–IV dieniais",
  /** Smulkus šriftas: kada nuolaida netaikoma */
  finePrint: "Netaikoma šventinėmis dienomis ir mokinių atostogų metu.",
  barText: `−${amount} € NUOLAIDA I–IV dieniais`,
  barCta: "Rezervuoti",
  href: "/gimtadieniai/rezervacija",
} as const;

/**
 * Lapkričio akcija: gimtadienio šventę užsakius lapkritį — kino vakaro popkornas dovanų.
 * Galioja visiems gimtadienio paketams (vardų nerašome). Po `endsAt` blokas pasislepia
 * pats (tikrinama naršyklėje), o `active: false` išjungia jį iš karto.
 */
export const POPCORN_OFFER = {
  id: "popcorn-gift-2026-11",
  active: true,
  /** Pirmas momentas, kai pasiūlymas NEBEGALIOJA (Lietuvos laiku). */
  endsAt: "2026-12-01T00:00:00+02:00",
  eyebrow: "Lapkričio dovana",
  title: "Popkornas dovanų!",
  text: "Užsakykite gimtadienio šventę lapkritį – kino vakaro popkorną šventei padovanosime mes.",
  finePrint: "Galioja visoms gimtadienio šventėms, užsakytoms iki lapkričio 30 d.",
  /** Užrašas popkorno papildymo kortelėje, kol akcija galioja */
  extraLabel: "Lapkritį – dovanų",
} as const;

/** Ar popkorno akcija galioja nurodytu momentu. */
export function popcornOfferLive(now: number = Date.now()): boolean {
  return POPCORN_OFFER.active && now < Date.parse(POPCORN_OFFER.endsAt);
}

/** Paketo kaina pirm.–ketv. (bazinė − nuolaida). */
export function weekdayPackagePrice(pkgId: string): number | null {
  const p = PARTY_PACKAGES.find((x) => x.id === pkgId);
  return p ? p.price - amount : null;
}
