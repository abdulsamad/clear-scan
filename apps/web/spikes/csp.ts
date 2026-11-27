// Spike: with a CSP that allows only one jsDelivr path, can we fetch a model with an integrity
// check, while every other outside request stays blocked?

const violations: string[] = [];
document.addEventListener('securitypolicyviolation', (e) => violations.push(e.blockedURI));

async function attempt(url: string, init?: RequestInit) {
  try {
    const response = await fetch(url, init);
    const bytes = (await response.arrayBuffer()).byteLength;
    return { ok: response.ok, bytes };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

window.spike = {
  async run(allowedUrl: string, integrity: string, otherPathUrl: string, otherHostUrl: string) {
    const results = {
      allowedWithIntegrity: await attempt(allowedUrl, { integrity, cache: 'no-store' }),
      allowedWrongIntegrity: await attempt(allowedUrl, {
        integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        cache: 'no-store',
      }),
      sameHostOtherPath: await attempt(otherPathUrl),
      otherHost: await attempt(otherHostUrl),
    };
    await new Promise((r) => setTimeout(r, 200)); // let violation events arrive
    return { ...results, violations };
  },
};

export {};
