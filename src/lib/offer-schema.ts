/**
 * Bendri schema.org Offer laukai, kurių Google reikalauja „Merchant listings"
 * (Search Console: hasMerchantReturnPolicy, shippingDetails).
 *
 * Paslauga / kuponas pristatomi elektroniniu būdu (patvirtinimas ar PDF į
 * el. paštą), todėl pristatymas nemokamas ir momentinis. Grąžinimo politika
 * atitinka /taisykles: „Atšaukus užsakymą, avansas negrąžinamas."
 */
export const OFFER_SHIPPING_DETAILS = {
  "@type": "OfferShippingDetails",
  shippingRate: { "@type": "MonetaryAmount", value: "0", currency: "EUR" },
  shippingDestination: { "@type": "DefinedRegion", addressCountry: "LT" },
  deliveryTime: {
    "@type": "ShippingDeliveryTime",
    handlingTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 0, unitCode: "DAY" },
    transitTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 0, unitCode: "DAY" },
  },
} as const;

export const OFFER_RETURN_POLICY = {
  "@type": "MerchantReturnPolicy",
  applicableCountry: "LT",
  returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
  merchantReturnLink: "https://bala.lt/taisykles",
} as const;
