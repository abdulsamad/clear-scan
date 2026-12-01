import { createCipheriv, createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { aesDecrypt, aesDecryptBlocks, aesEncrypt, aesEncryptBlocks, md5, rc4 } from '../src/crypto';

const bytes = (text: string) => new TextEncoder().encode(text);
const hex = (data: Uint8Array) => Buffer.from(data).toString('hex');

describe('md5', () => {
  it.each(['', 'abc', 'message digest', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'x'.repeat(1000)])(
    'matches Node for %#',
    (text) => {
      expect(hex(md5(bytes(text)))).toBe(createHash('md5').update(text).digest('hex'));
    },
  );
});

describe('rc4', () => {
  it('matches the RFC 6229 vector and is its own inverse', () => {
    // Key 0x0102030405: the first keystream bytes are b2 39 63 05 f0 3d c0 27.
    const stream = rc4(Uint8Array.of(1, 2, 3, 4, 5), new Uint8Array(8));
    expect(hex(stream)).toBe('b2396305f03dc027');
    const text = bytes('Attack at dawn');
    expect(rc4(bytes('Key'), rc4(bytes('Key'), text))).toEqual(text);
  });
});

describe('aes', () => {
  const key = Uint8Array.from({ length: 32 }, (_, i) => i);

  it('encrypts with a fresh IV and PKCS#5 padding, as Node does, and decrypts it back', async () => {
    const data = bytes('a string inside a PDF');
    const encrypted = await aesEncrypt(key, data);
    const node = createCipheriv('aes-256-cbc', key, encrypted.subarray(0, 16));
    expect(hex(encrypted.subarray(16))).toBe(
      Buffer.concat([node.update(data), node.final()]).toString('hex'),
    );
    expect(await aesDecrypt(key, encrypted)).toEqual(data);
    expect(await aesDecrypt(key, encrypted.subarray(0, 16))).toEqual(new Uint8Array());
  });

  it('handles whole blocks without padding both ways', async () => {
    const iv = new Uint8Array(16).fill(7);
    const data = Uint8Array.from({ length: 48 }, (_, i) => i * 3);
    const encrypted = await aesEncryptBlocks(key.subarray(0, 16), iv, data);
    const node = createCipheriv('aes-128-cbc', key.subarray(0, 16), iv).setAutoPadding(false);
    expect(hex(encrypted)).toBe(Buffer.concat([node.update(data), node.final()]).toString('hex'));
    expect(await aesDecryptBlocks(key.subarray(0, 16), iv, encrypted)).toEqual(data);
  });
});
