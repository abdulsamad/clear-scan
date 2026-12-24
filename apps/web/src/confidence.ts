/**
 * Pages below this mean word confidence are worth a manual check. On its own, apart from the summary
 * that draws it: the usage event's rough share of such pages (usage.ts, ADR 13) is worked out in code
 * that loads with the page, and the summary's is not.
 */
export const LOW_CONFIDENCE = 60;
