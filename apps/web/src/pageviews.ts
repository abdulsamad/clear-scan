// Page views, counted by Cloudflare Web Analytics (ADR 76): the one outside script the site runs. It is
// pinned: the CSP (public/_headers) allows only this address, and the browser refuses the file if its
// hash differs. To move to another version, read the new file first, then change both here and there.
import { globalPrivacyControl } from './privacy';

declare const __SITE_HOST__: string;

const SCRIPT =
  'https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092';
const INTEGRITY =
  'sha512-UKNk8GbxkABxKcXYuLkO16EleLGUkcvJWtpSNmExE0Too3ZaFAxTscNWEc1OdAv5/BikHawapSCaiD2XCmp+Bw==';
/** Names the site to Cloudflare. Public: every page that is counted carries it. */
const TOKEN = '0315c5601fb24e8499baaec3193fa807';

// Only at the site's own address, so previews, forks and tests are never counted.
if (location.hostname === __SITE_HOST__ && !globalPrivacyControl()) {
  const script = document.createElement('script');
  script.src = SCRIPT;
  script.integrity = INTEGRITY;
  script.crossOrigin = 'anonymous';
  // `spa: false`: only page loads are counted, not the address changes made within one.
  script.dataset.cfBeacon = JSON.stringify({ token: TOKEN, spa: false });
  document.head.append(script);
}
