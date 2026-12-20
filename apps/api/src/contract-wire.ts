// The ONLY place that writes the previous brand spelling: values the pinned @kiorly/engines 0.26.0 / contracts still validate.
// Delete this file when the contracts 2.0.0 / engines 1.0.0 libs cutover lands (a separate PR); every other file uses Kiorly names.
export const OPERATING_MODE_MARKETPLACE = "KIOREX_MARKETPLACE" as const;
export const OPERATING_MODE_STANDALONE = "KIORLY_STANDALONE" as const;
export const REFERENCE_FEED_CONTRACT = "kiorex.reference-feed.v1" as const;
/** The booking channel in the RadiologyAppointmentBooked event: validated by the contracts event schema (enum) until contracts 2.0.0. */
export const bookingChannelWire = (channel: string): string => (channel === "KIORLY" ? "KIOREX" : channel);
