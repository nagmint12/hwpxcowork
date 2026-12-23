import { Buffer } from 'buffer/';
import { hmac } from '@noble/hashes/hmac';
import { sha1 } from '@noble/hashes/sha1';
import { sha256 } from '@noble/hashes/sha256';
import { sha512 } from '@noble/hashes/sha512';
const HASHES = { sha1, sha256, sha512 };
const pick = algorithm => { const hash = HASHES[algorithm]; if (!hash) throw new Error('Unsupported digest ' + algorithm); return hash; };
const wrap = hash => ({
  update(value, encoding) { hash.update(typeof value === 'string' ? Buffer.from(value, encoding) : value); return this; },
  digest(encoding) { const bytes = Buffer.from(hash.digest()); return encoding ? bytes.toString(encoding) : bytes; },
});
export const createHash = algorithm => wrap(pick(algorithm).create());
export const createHmac = (algorithm, key) => wrap(hmac.create(pick(algorithm), typeof key === 'string' ? Buffer.from(key) : key));
export const randomUUID = () => globalThis.crypto.randomUUID();
export const randomBytes = length => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(length)));
export const randomInt = (min, max) => { if (max === undefined) { max = min; min = 0; } return min + Math.floor(Math.random() * (max - min)); };
export function timingSafeEqual(a, b) { if (a.length !== b.length) throw new RangeError('length'); let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }
export const webcrypto = globalThis.crypto;
const off = () => { throw new Error('설치판에서 제공합니다: 암호화'); };
export const createCipheriv = off, createDecipheriv = off, createPrivateKey = off, createPublicKey = off, sign = off, verify = off, scryptSync = off, generateKeyPairSync = off;
export default { createHash, createHmac, randomBytes, randomUUID, randomInt, timingSafeEqual, webcrypto, createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, sign, verify, scryptSync, generateKeyPairSync };
