/** Whether the browser sends Global Privacy Control: then nothing is counted (ADR 13, 76). */
export const globalPrivacyControl = () =>
  (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
