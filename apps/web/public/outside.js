// Page views, counted by Cloudflare Web Analytics (ADR 76): the one outside script the site runs. It is
// pinned: the CSP (_headers) allows only this address, and the browser refuses the file if its hash
// differs. To move to another version, read the new file first, then change both here and there.
//
// A file of its own, out of the bundle and of the service worker's list, under a name no blocker looks for:
// whatever stops it must never stop the tool.
(function () {
  // Only at the site's own address, so previews, forks and tests are never counted.
  var canonical = document.querySelector('link[rel="canonical"]');
  if (!canonical || new URL(canonical.href).host !== location.host) return;
  if (navigator.globalPrivacyControl === true) return;
  var script = document.createElement('script');
  script.src =
    'https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092';
  script.integrity =
    'sha512-UKNk8GbxkABxKcXYuLkO16EleLGUkcvJWtpSNmExE0Too3ZaFAxTscNWEc1OdAv5/BikHawapSCaiD2XCmp+Bw==';
  script.crossOrigin = 'anonymous';
  // The token names the site to Cloudflare and is public. `spa: false`: only page loads are counted, not
  // the address changes made within one.
  script.dataset.cfBeacon = JSON.stringify({ token: 'db25b43f61bb4e0982299a0e2faf6746', spa: false });
  document.head.append(script);
})();
