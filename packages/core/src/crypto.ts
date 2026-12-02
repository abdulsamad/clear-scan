// The ciphers and hashes of PDF's standard security handler (ADR 35). MD5 and RC4 are written here:
// Web Crypto has neither, and both are small. AES and SHA-2 come from Web Crypto (`crypto.subtle`).

/** MD5 (RFC 1321) of `data`. */
export function md5(data: Uint8Array): Uint8Array {
  const length = data.length;
  const blocks = ((length + 8) >>> 6) + 1;
  const words = new Uint32Array(blocks * 16);
  for (let i = 0; i < length; i++)
    words[i >>> 2] = (words[i >>> 2] as number) | ((data[i] as number) << ((i % 4) * 8));
  words[length >>> 2] = (words[length >>> 2] as number) | (0x80 << ((length % 4) * 8));
  words[blocks * 16 - 2] = (length * 8) >>> 0;
  words[blocks * 16 - 1] = Math.floor((length * 8) / 2 ** 32);
  let [a, b, c, d] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let block = 0; block < blocks; block++) {
    const x = words.subarray(block * 16, block * 16 + 16);
    const [aa, bb, cc, dd] = [a, b, c, d];
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const sum = (a + f + (MD5_K[i] as number) + (x[g] as number)) | 0;
      const shift = MD5_S[i] as number;
      [a, d, c] = [d, c, b];
      b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
    }
    [a, b, c, d] = [(a + aa) | 0, (b + bb) | 0, (c + cc) | 0, (d + dd) | 0];
  }
  const out = new Uint8Array(16);
  for (const [k, word] of [a, b, c, d].entries()) {
    for (let j = 0; j < 4; j++) out[k * 4 + j] = (word >>> (j * 8)) & 0xff;
  }
  return out;
}

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9,
  14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15,
  21, 6, 10, 15, 21,
];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);

/** RC4 with `key` over `data` (the same both ways). */
export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + (s[i] as number) + (key[i % key.length] as number)) & 0xff;
    [s[i], s[j]] = [s[j] as number, s[i] as number];
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 0xff;
    j = (j + (s[i] as number)) & 0xff;
    [s[i], s[j]] = [s[j] as number, s[i] as number];
    out[k] = (data[k] as number) ^ (s[((s[i] as number) + (s[j] as number)) & 0xff] as number);
  }
  return out;
}

const aesKey = (key: Uint8Array, usage: KeyUsage) =>
  crypto.subtle.importKey('raw', key as Uint8Array<ArrayBuffer>, 'AES-CBC', false, [usage]);

/** AES-CBC with PKCS#5 padding, as PDF encrypts strings and streams: a random IV, then the ciphertext. */
export async function aesEncrypt(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-CBC', iv },
      await aesKey(key, 'encrypt'),
      data as Uint8Array<ArrayBuffer>,
    ),
  );
  const out = new Uint8Array(16 + encrypted.length);
  out.set(iv);
  out.set(encrypted, 16);
  return out;
}

/**
 * The reverse of `aesEncrypt`: `data` is the IV, then the ciphertext. Nothing after the IV (some
 * writers leave empty strings so) is an empty string; ciphertext that isn't whole blocks or whose
 * padding is invalid is decrypted without removing padding.
 */
export async function aesDecrypt(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (data.length <= 16) return new Uint8Array();
  const [iv, ciphertext] = [
    data.subarray(0, 16),
    data.subarray(16, 16 + Math.floor((data.length - 16) / 16) * 16),
  ];
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-CBC', iv: iv as Uint8Array<ArrayBuffer> },
        await aesKey(key, 'decrypt'),
        ciphertext as Uint8Array<ArrayBuffer>,
      ),
    );
  } catch {
    return aesDecryptBlocks(key, iv, ciphertext);
  }
}

/** AES-CBC encryption of whole blocks, without padding (Web Crypto pads: the extra block is dropped). */
export async function aesEncryptBlocks(
  key: Uint8Array,
  iv: Uint8Array,
  data: Uint8Array,
): Promise<Uint8Array> {
  const out = await crypto.subtle.encrypt(
    { name: 'AES-CBC', iv: iv as Uint8Array<ArrayBuffer> },
    await aesKey(key, 'encrypt'),
    data as Uint8Array<ArrayBuffer>,
  );
  return new Uint8Array(out, 0, data.length);
}

/**
 * AES-CBC decryption of whole blocks, without padding. Web Crypto insists on valid padding, so one
 * block is added whose decryption is a full padding block: the encryption of sixteen 16s chained to
 * the last ciphertext block.
 */
export async function aesDecryptBlocks(
  key: Uint8Array,
  iv: Uint8Array,
  data: Uint8Array,
): Promise<Uint8Array> {
  if (!data.length) return new Uint8Array();
  const last = data.subarray(data.length - 16);
  const padding = await aesEncryptBlocks(key, last, new Uint8Array(16).fill(16));
  const extended = new Uint8Array(data.length + 16);
  extended.set(data);
  extended.set(padding, data.length);
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-CBC', iv: iv as Uint8Array<ArrayBuffer> },
      await aesKey(key, 'decrypt'),
      extended,
    ),
  );
}

export async function sha(bits: 256 | 384 | 512, data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(`SHA-${bits}`, data as Uint8Array<ArrayBuffer>));
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
