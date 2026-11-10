"use client";

import { useSyncExternalStore } from "react";
import { POPCORN_OFFER, popcornOfferLive } from "@/lib/offers";

// Serveryje (statinis puslapis) rodome pagal `active`; naršyklėje dar patikriname datą,
// kad po lapkričio 30 d. blokas pasislėptų ir be naujo diegimo.
const noop = () => () => {};
function useOfferLive() {
  return useSyncExternalStore(noop, () => popcornOfferLive(), () => POPCORN_OFFER.active);
}

// Kibirėlio juostos: 7 juostos siaurėja į apačią (viršus 22–98, apačia 34–86).
const STRIPES = Array.from({ length: 7 }, (_, i) => {
  const t0 = 22 + (76 / 7) * i, t1 = 22 + (76 / 7) * (i + 1);
  const b0 = 34 + (52 / 7) * i, b1 = 34 + (52 / 7) * (i + 1);
  return { d: `M${t0} 56 L${t1} 56 L${b1} 134 L${b0} 134 Z`, red: i % 2 === 0 };
});

// Popkorno „debesėliai“ virš kibirėlio: [cx, cy, r]
const PUFFS = [
  [30, 50, 9], [42, 44, 11], [56, 40, 12], [70, 43, 11], [84, 48, 10], [92, 54, 7],
  [36, 34, 8], [50, 28, 10], [64, 27, 9], [77, 33, 9], [57, 17, 8], [24, 56, 6],
];

export function PopcornBucket({ className = "" }) {
  return (
    <svg className={`popcorn-bucket ${className}`} viewBox="0 0 120 148" fill="none" aria-hidden="true">
      <ellipse cx="60" cy="140" rx="34" ry="5" fill="rgba(0,0,0,0.28)" />
      {/* skraidantys gabaliukai */}
      <g className="pc-fly pc-fly-1"><circle cx="18" cy="16" r="5" fill="#fff4dc" /><circle cx="21" cy="14" r="3.4" fill="#ffe7b3" /></g>
      <g className="pc-fly pc-fly-2"><circle cx="100" cy="22" r="4.5" fill="#fff4dc" /><circle cx="97" cy="20" r="3" fill="#ffe7b3" /></g>
      <g className="pc-fly pc-fly-3"><circle cx="106" cy="70" r="3.6" fill="#fff4dc" /></g>
      {/* popkorno kalnelis */}
      {PUFFS.map(([cx, cy, r], i) => (
        <g key={i}>
          <circle cx={cx} cy={cy} r={r} fill="#fff4dc" />
          <circle cx={cx - r * 0.3} cy={cy - r * 0.3} r={r * 0.55} fill="#ffffff" />
          <circle cx={cx + r * 0.35} cy={cy + r * 0.3} r={r * 0.32} fill="#f2c36b" />
        </g>
      ))}
      {/* kibirėlis */}
      {STRIPES.map((s, i) => (
        <path key={i} d={s.d} fill={s.red ? "#e8222b" : "#ffffff"} />
      ))}
      <path d="M22 56 L98 56 L86 134 L34 134 Z" fill="url(#pcShade)" />
      {/* banguotas kraštas */}
      <path
        d="M20 58 q5.4 -7 10.9 0 q5.4 -7 10.9 0 q5.4 -7 10.9 0 q5.4 -7 10.9 0 q5.4 -7 10.9 0 q5.4 -7 10.9 0 q5.4 -7 10.9 0 v4 H20 z"
        fill="#ffffff"
      />
      <defs>
        <linearGradient id="pcShade" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#000" stopOpacity="0.18" />
          <stop offset="0.45" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.22" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export default function PopcornOffer() {
  const live = useOfferLive();
  if (!live) return null;
  return (
    <aside className="popcorn-offer" aria-label={`${POPCORN_OFFER.eyebrow}: ${POPCORN_OFFER.title}`}>
      <PopcornBucket />
      <div className="popcorn-offer-body">
        <div className="popcorn-offer-eyebrow">{POPCORN_OFFER.eyebrow}</div>
        <div className="popcorn-offer-title">{POPCORN_OFFER.title}</div>
        <p className="popcorn-offer-text">{POPCORN_OFFER.text}</p>
        <p className="popcorn-offer-fine">{POPCORN_OFFER.finePrint}</p>
      </div>
    </aside>
  );
}

/** Popkorno papildymo kaina: kol akcija galioja — perbraukta kaina ir „Lapkritį – dovanų“. */
export function PopcornExtraPrice({ price }) {
  const live = useOfferLive();
  if (!live) return <div className="extra-price">{price}</div>;
  return (
    <div className="extra-price extra-price-gift">
      <s>{price}</s>
      <span className="extra-gift-badge">{POPCORN_OFFER.extraLabel}</span>
    </div>
  );
}
