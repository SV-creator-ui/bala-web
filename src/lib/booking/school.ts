/**
 * Mokyklos (klasės) šventė — kalėdinis pasiūlymas mokykloms.
 * Vienas tiesos šaltinis kainai ir trukmei (klientas + serveris).
 * DB grafiko apsauga (supabase/migration_013_school.sql → booking_guard_range)
 * kartoja tas pačias trukmes — keičiant trukmę, keiskite ir ten.
 */

export type SchoolPackageId = "school_2h" | "school_25h";

export type SchoolPackage = {
  id: SchoolPackageId;
  name: string;
  durationMin: number;
  /** Kaina vienam žaidėjui, € */
  pricePerPlayer: number;
  /** Mažiausia šventės suma, € */
  minTotal: number;
};

export const SCHOOL_PACKAGES: readonly SchoolPackage[] = [
  { id: "school_2h", name: "Šventė 2 val.", durationMin: 120, pricePerPlayer: 13, minTotal: 250 },
  { id: "school_25h", name: "Šventė 2,5 val.", durationMin: 150, pricePerPlayer: 16, minTotal: 300 },
];

/** Mokinių (žaidėjų) skaičiaus ribos */
export const SCHOOL_MIN_PLAYERS = 1;
export const SCHOOL_MAX_PLAYERS = 30;

export function getSchoolPackage(id: string): SchoolPackage | undefined {
  return SCHOOL_PACKAGES.find((p) => p.id === id);
}

/** Šventės kaina: žaidėjai × kaina, bet ne mažiau nei minimali suma. */
export function schoolTotal(pkg: SchoolPackage, players: number): number {
  return Math.max(pkg.minTotal, players * pkg.pricePerPlayer);
}
