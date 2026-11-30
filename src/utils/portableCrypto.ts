/**
 * @file portableCrypto.ts
 * @description PBKDF2-HMAC-SHA256 (100,000 iterations) + native WebCrypto AES-256-GCM
 * (with RFC-compliant SHA256-CTR + HMAC-SHA256 fallback for non-secure file:// contexts)
 * and memory-only DEK wrapping for encrypting localStorage at rest.
 */

export type EncryptionAlg = 'pbkdf2-sha256-ctr-hmac-v1' | 'pbkdf2-sha256-aes-gcm-v2';

export interface EncryptedEnvelope {
  encrypted: true;
  alg: EncryptionAlg;
  iterations: number;
  salt: string; // hex
  iv: string; // hex
  mac?: string; // hex HMAC (required for ctr-hmac-v1)
  ciphertext: string; // base64
}

export interface SessionEncryptedEnvelope {
  encrypted: true;
  alg: 'dek-sha256-ctr-hmac-v1';
  lockId: string;
  iv: string; // hex
  mac: string; // hex HMAC
  ciphertext: string; // base64
}

export interface PortableLockMetadata {
  lockId: string;
  alg: EncryptionAlg;
  iterations: number;
  salt: string; // hex
  verifier: string; // hex HMAC
  wrappedDataKey?: EncryptedEnvelope;
  hint?: string;
  createdAt: string;
}

export const SENSITIVE_STORAGE_KEYS = [
  'pesobudget_months_v3',
  'pesobudget_changelog_v1',
  'pesobudget_cloud_backups_v3',
] as const;

const LEGACY_ITERATIONS = 6000;
export const DEFAULT_ITERATIONS = 100_000;
const PORTABLE_LOCK_STORAGE_KEY = 'pesobudget_portable_lock_v1';
const LEGACY_SESSION_UNLOCKED_KEY = 'pesobudget_session_unlocked_lock_id_v1';

// Kept strictly in JS memory during the current unlocked tab session (never localStorage/sessionStorage)
let sessionPortablePassword: string | null = null;
let sessionUnlockedLockId: string | null = null;
let sessionDataKey: Uint8Array | null = null; // 64 bytes: 32B encKey + 32B macKey

export function setActivePortablePassword(password: string | null): void {
  sessionPortablePassword = password;
}

export function getActivePortablePassword(): string | null {
  return sessionPortablePassword;
}

export function hasActiveSessionDataKey(): boolean {
  return Boolean(sessionDataKey && sessionDataKey.length === 64 && sessionUnlockedLockId);
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (v.encrypted !== true) return false;
  if (typeof v.salt !== 'string' || typeof v.iv !== 'string' || typeof v.ciphertext !== 'string') {
    return false;
  }
  if (v.alg === 'pbkdf2-sha256-aes-gcm-v2') {
    return true;
  }
  if (v.alg === 'pbkdf2-sha256-ctr-hmac-v1') {
    return typeof v.mac === 'string';
  }
  return false;
}

export function isSessionEncryptedEnvelope(value: unknown): value is SessionEncryptedEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.encrypted === true &&
    v.alg === 'dek-sha256-ctr-hmac-v1' &&
    typeof v.lockId === 'string' &&
    typeof v.iv === 'string' &&
    typeof v.mac === 'string' &&
    typeof v.ciphertext === 'string'
  );
}

// ---------- UTF-8 / Hex / Base64 helpers ----------

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function utf8ToBytes(str: string): Uint8Array {
  return textEncoder.encode(str);
}

function bytesToUtf8(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function randomBytes(len: number): Uint8Array {
  const out = new Uint8Array(len);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(out);
    return out;
  }
  for (let i = 0; i < len; i++) {
    out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

function hasWebCryptoSubtle(): boolean {
  return (
    typeof crypto !== 'undefined' &&
    typeof crypto.subtle !== 'undefined' &&
    typeof crypto.subtle.importKey === 'function' &&
    typeof crypto.subtle.deriveBits === 'function' &&
    typeof crypto.subtle.deriveKey === 'function' &&
    typeof crypto.subtle.encrypt === 'function' &&
    typeof crypto.subtle.decrypt === 'function'
  );
}

// ---------- Standard RFC 6234 SHA-256 (with midstate acceleration for PBKDF2) ----------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const W_BUF = new Uint32Array(64);

function compressBlock(state: Uint32Array, blockBytes: Uint8Array, offset: number): void {
  for (let i = 0; i < 16; i++) {
    const p = offset + i * 4;
    W_BUF[i] =
      ((blockBytes[p] << 24) |
        (blockBytes[p + 1] << 16) |
        (blockBytes[p + 2] << 8) |
        blockBytes[p + 3]) >>>
      0;
  }
  for (let i = 16; i < 64; i++) {
    const w15 = W_BUF[i - 15];
    const w2 = W_BUF[i - 2];
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    W_BUF[i] = (W_BUF[i - 16] + s0 + W_BUF[i - 7] + s1) >>> 0;
  }

  let a = state[0];
  let b = state[1];
  let c = state[2];
  let d = state[3];
  let e = state[4];
  let f = state[5];
  let g = state[6];
  let h = state[7];

  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + S1 + ch + SHA256_K[i] + W_BUF[i]) >>> 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (S0 + maj) >>> 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  state[0] = (state[0] + a) >>> 0;
  state[1] = (state[1] + b) >>> 0;
  state[2] = (state[2] + c) >>> 0;
  state[3] = (state[3] + d) >>> 0;
  state[4] = (state[4] + e) >>> 0;
  state[5] = (state[5] + f) >>> 0;
  state[6] = (state[6] + g) >>> 0;
  state[7] = (state[7] + h) >>> 0;
}

function sha256(data: Uint8Array): Uint8Array {
  const len = data.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const state = new Uint32Array(SHA256_INIT);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    compressBlock(state, padded, offset);
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) {
    outView.setUint32(i * 4, state[i], false);
  }
  return out;
}

function compressMidstateWords(
  midstate: Uint32Array,
  inWords8: Uint32Array,
  outWords8: Uint32Array
): void {
  W_BUF[0] = inWords8[0];
  W_BUF[1] = inWords8[1];
  W_BUF[2] = inWords8[2];
  W_BUF[3] = inWords8[3];
  W_BUF[4] = inWords8[4];
  W_BUF[5] = inWords8[5];
  W_BUF[6] = inWords8[6];
  W_BUF[7] = inWords8[7];
  W_BUF[8] = 0x80000000;
  W_BUF[9] = 0;
  W_BUF[10] = 0;
  W_BUF[11] = 0;
  W_BUF[12] = 0;
  W_BUF[13] = 0;
  W_BUF[14] = 0;
  W_BUF[15] = 768; // (64 + 32) * 8 bits

  for (let i = 16; i < 64; i++) {
    const w15 = W_BUF[i - 15];
    const w2 = W_BUF[i - 2];
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    W_BUF[i] = (W_BUF[i - 16] + s0 + W_BUF[i - 7] + s1) >>> 0;
  }

  let a = midstate[0];
  let b = midstate[1];
  let c = midstate[2];
  let d = midstate[3];
  let e = midstate[4];
  let f = midstate[5];
  let g = midstate[6];
  let h = midstate[7];

  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + S1 + ch + SHA256_K[i] + W_BUF[i]) >>> 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (S0 + maj) >>> 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  outWords8[0] = (midstate[0] + a) >>> 0;
  outWords8[1] = (midstate[1] + b) >>> 0;
  outWords8[2] = (midstate[2] + c) >>> 0;
  outWords8[3] = (midstate[3] + d) >>> 0;
  outWords8[4] = (midstate[4] + e) >>> 0;
  outWords8[5] = (midstate[5] + f) >>> 0;
  outWords8[6] = (midstate[6] + g) >>> 0;
  outWords8[7] = (midstate[7] + h) >>> 0;
}

function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const blockSize = 64;
  const k = key.length > blockSize ? sha256(key) : key;
  const ipad = new Uint8Array(blockSize + message.length);
  const opad = new Uint8Array(blockSize + 32);

  for (let i = 0; i < blockSize; i++) {
    const kb = i < k.length ? k[i] : 0;
    ipad[i] = kb ^ 0x36;
    opad[i] = kb ^ 0x5c;
  }
  ipad.set(message, blockSize);
  const inner = sha256(ipad);
  opad.set(inner, blockSize);
  return sha256(opad);
}

function pbkdf2Sha256(
  password: string,
  salt: Uint8Array,
  iterations: number,
  keyLenBytes: number
): Uint8Array {
  const passBytes = utf8ToBytes(password);
  const k = passBytes.length > 64 ? sha256(passBytes) : passBytes;

  const ipadBlock = new Uint8Array(64);
  const opadBlock = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    const kb = i < k.length ? k[i] : 0;
    ipadBlock[i] = kb ^ 0x36;
    opadBlock[i] = kb ^ 0x5c;
  }

  const ipadMid = new Uint32Array(SHA256_INIT);
  compressBlock(ipadMid, ipadBlock, 0);

  const opadMid = new Uint32Array(SHA256_INIT);
  compressBlock(opadMid, opadBlock, 0);

  const blocks = Math.ceil(keyLenBytes / 32);
  const dk = new Uint8Array(blocks * 32);
  const uWords = new Uint32Array(8);
  const innerWords = new Uint32Array(8);
  const tWords = new Uint32Array(8);

  for (let blockIdx = 1; blockIdx <= blocks; blockIdx++) {
    const blockInput = new Uint8Array(salt.length + 4);
    blockInput.set(salt);
    blockInput[salt.length] = (blockIdx >>> 24) & 0xff;
    blockInput[salt.length + 1] = (blockIdx >>> 16) & 0xff;
    blockInput[salt.length + 2] = (blockIdx >>> 8) & 0xff;
    blockInput[salt.length + 3] = blockIdx & 0xff;

    const u0 = hmacSha256(passBytes, blockInput);
    const u0View = new DataView(u0.buffer);
    for (let j = 0; j < 8; j++) {
      const word = u0View.getUint32(j * 4, false);
      uWords[j] = word;
      tWords[j] = word;
    }

    for (let iter = 1; iter < iterations; iter++) {
      compressMidstateWords(ipadMid, uWords, innerWords);
      compressMidstateWords(opadMid, innerWords, uWords);
      for (let j = 0; j < 8; j++) {
        tWords[j] ^= uWords[j];
      }
    }

    const outView = new DataView(dk.buffer, (blockIdx - 1) * 32, 32);
    for (let j = 0; j < 8; j++) {
      outView.setUint32(j * 4, tWords[j], false);
    }
  }

  // Clear temporary key schedules
  ipadBlock.fill(0);
  opadBlock.fill(0);
  ipadMid.fill(0);
  opadMid.fill(0);
  uWords.fill(0);
  innerWords.fill(0);
  tWords.fill(0);

  return dk.subarray(0, keyLenBytes);
}

async function deriveKeyBytesAsync(
  password: string,
  salt: Uint8Array,
  iterations: number,
  keyLenBytes: number
): Promise<Uint8Array> {
  if (hasWebCryptoSubtle()) {
    try {
      const baseKey = await crypto.subtle.importKey(
        'raw',
        toArrayBuffer(utf8ToBytes(password)),
        'PBKDF2',
        false,
        ['deriveBits']
      );
      const bits = await crypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          hash: 'SHA-256',
          salt: toArrayBuffer(salt),
          iterations,
        },
        baseKey,
        keyLenBytes * 8
      );
      return new Uint8Array(bits);
    } catch {
      // Fall back cleanly to pure-JS PBKDF2
    }
  }
  return pbkdf2Sha256(password, salt, iterations, keyLenBytes);
}

function applyCtrKeystream(
  data: Uint8Array,
  encKey: Uint8Array,
  iv: Uint8Array
): Uint8Array {
  const out = new Uint8Array(data.length);
  const counterBlock = new Uint8Array(encKey.length + iv.length + 4);
  counterBlock.set(encKey, 0);
  counterBlock.set(iv, encKey.length);

  let offset = 0;
  let counter = 0;
  while (offset < data.length) {
    const pos = encKey.length + iv.length;
    counterBlock[pos] = (counter >>> 24) & 0xff;
    counterBlock[pos + 1] = (counter >>> 16) & 0xff;
    counterBlock[pos + 2] = (counter >>> 8) & 0xff;
    counterBlock[pos + 3] = counter & 0xff;
    const keystream = sha256(counterBlock);
    const chunk = Math.min(32, data.length - offset);
    for (let i = 0; i < chunk; i++) {
      out[offset + i] = data[offset + i] ^ keystream[i];
    }
    offset += chunk;
    counter++;
  }
  return out;
}

// ---------- Public Encryption & Lock API ----------

export function createPortableLockMetadata(
  password: string,
  hint?: string
): PortableLockMetadata {
  const salt = randomBytes(16);
  const lockId = `lock_${bytesToHex(randomBytes(8))}`;
  const dk = pbkdf2Sha256(password, salt, DEFAULT_ITERATIONS, 64);
  const macKey = dk.subarray(32, 64);
  const verifier = bytesToHex(
    hmacSha256(macKey, utf8ToBytes(`PESOBUDGET_LOCK_VERIFIER_V1:${lockId}`))
  );
  const dek = randomBytes(64);
  const wrappedDataKey = encryptTextWithPassword(bytesToBase64(dek), password);
  dek.fill(0);
  dk.fill(0);

  return {
    lockId,
    alg: 'pbkdf2-sha256-ctr-hmac-v1',
    iterations: DEFAULT_ITERATIONS,
    salt: bytesToHex(salt),
    verifier,
    wrappedDataKey,
    hint: hint?.trim() ? hint.trim().slice(0, 120) : undefined,
    createdAt: new Date().toISOString(),
  };
}

export async function createPortableLockWithSessionAsync(
  password: string,
  hint?: string
): Promise<{ meta: PortableLockMetadata; dataKey: Uint8Array }> {
  const salt = randomBytes(16);
  const lockId = `lock_${bytesToHex(randomBytes(8))}`;
  const dk = await deriveKeyBytesAsync(password, salt, DEFAULT_ITERATIONS, 64);
  const macKey = dk.subarray(32, 64);
  const verifier = bytesToHex(
    hmacSha256(macKey, utf8ToBytes(`PESOBUDGET_LOCK_VERIFIER_V1:${lockId}`))
  );
  dk.fill(0);

  const dek = randomBytes(64);
  const wrappedDataKey = await encryptTextWithPasswordAsync(bytesToBase64(dek), password);

  return {
    meta: {
      lockId,
      alg: wrappedDataKey.alg,
      iterations: DEFAULT_ITERATIONS,
      salt: bytesToHex(salt),
      verifier,
      wrappedDataKey,
      hint: hint?.trim() ? hint.trim().slice(0, 120) : undefined,
      createdAt: new Date().toISOString(),
    },
    dataKey: dek,
  };
}

export async function createPortableLockMetadataAsync(
  password: string,
  hint?: string
): Promise<PortableLockMetadata> {
  const { meta, dataKey } = await createPortableLockWithSessionAsync(password, hint);
  dataKey.fill(0);
  return meta;
}

export function verifyPortableLockPassword(
  lockMeta: PortableLockMetadata,
  password: string
): boolean {
  try {
    const salt = hexToBytes(lockMeta.salt);
    const dk = pbkdf2Sha256(password, salt, lockMeta.iterations || LEGACY_ITERATIONS, 64);
    const macKey = dk.subarray(32, 64);
    const expected = hexToBytes(lockMeta.verifier);
    const actual = hmacSha256(
      macKey,
      utf8ToBytes(`PESOBUDGET_LOCK_VERIFIER_V1:${lockMeta.lockId}`)
    );
    dk.fill(0);
    return constantTimeEqual(actual, expected);
  } catch {
    return false;
  }
}

export async function verifyPortableLockPasswordAsync(
  lockMeta: PortableLockMetadata,
  password: string
): Promise<boolean> {
  try {
    const salt = hexToBytes(lockMeta.salt);
    const dk = await deriveKeyBytesAsync(
      password,
      salt,
      lockMeta.iterations || LEGACY_ITERATIONS,
      64
    );
    const macKey = dk.subarray(32, 64);
    const expected = hexToBytes(lockMeta.verifier);
    const actual = hmacSha256(
      macKey,
      utf8ToBytes(`PESOBUDGET_LOCK_VERIFIER_V1:${lockMeta.lockId}`)
    );
    dk.fill(0);
    return constantTimeEqual(actual, expected);
  } catch {
    return false;
  }
}

export async function verifyAndUnlockPortableLockAsync(
  lockMeta: PortableLockMetadata,
  password: string
): Promise<{ valid: boolean }> {
  try {
    const salt = hexToBytes(lockMeta.salt);
    const dk = await deriveKeyBytesAsync(
      password,
      salt,
      lockMeta.iterations || LEGACY_ITERATIONS,
      64
    );
    const macKey = dk.subarray(32, 64);
    const expected = hexToBytes(lockMeta.verifier);
    const actual = hmacSha256(
      macKey,
      utf8ToBytes(`PESOBUDGET_LOCK_VERIFIER_V1:${lockMeta.lockId}`)
    );
    if (!constantTimeEqual(actual, expected)) {
      dk.fill(0);
      return { valid: false };
    }

    let dataKey: Uint8Array;
    if (lockMeta.wrappedDataKey && isEncryptedEnvelope(lockMeta.wrappedDataKey)) {
      const b64 = await decryptTextWithPasswordAsync(lockMeta.wrappedDataKey, password);
      const unwrapped = base64ToBytes(b64);
      if (unwrapped.length !== 64) {
        dk.fill(0);
        return { valid: false };
      }
      dataKey = unwrapped;
    } else {
      dataKey = new Uint8Array(dk);
    }

    dk.fill(0);
    markSessionUnlocked(lockMeta.lockId, password, lockMeta, dataKey);
    dataKey.fill(0);
    return { valid: true };
  } catch {
    return { valid: false };
  }
}

export function encryptTextWithPassword(
  plaintext: string,
  password: string
): EncryptedEnvelope {
  const salt = randomBytes(16);
  const iv = randomBytes(16);
  const dk = pbkdf2Sha256(password, salt, DEFAULT_ITERATIONS, 64);
  const encKey = dk.subarray(0, 32);
  const macKey = dk.subarray(32, 64);

  const plainBytes = utf8ToBytes(plaintext);
  const cipherBytes = applyCtrKeystream(plainBytes, encKey, iv);

  const macInput = new Uint8Array(iv.length + cipherBytes.length);
  macInput.set(iv, 0);
  macInput.set(cipherBytes, iv.length);
  const mac = hmacSha256(macKey, macInput);
  dk.fill(0);

  return {
    encrypted: true,
    alg: 'pbkdf2-sha256-ctr-hmac-v1',
    iterations: DEFAULT_ITERATIONS,
    salt: bytesToHex(salt),
    iv: bytesToHex(iv),
    mac: bytesToHex(mac),
    ciphertext: bytesToBase64(cipherBytes),
  };
}

export async function encryptTextWithPasswordAsync(
  plaintext: string,
  password: string,
  preferPortableCtrHmac = false
): Promise<EncryptedEnvelope> {
  const salt = randomBytes(16);
  const plainBytes = utf8ToBytes(plaintext);

  if (!preferPortableCtrHmac && hasWebCryptoSubtle()) {
    try {
      const iv = randomBytes(12);
      const baseKey = await crypto.subtle.importKey(
        'raw',
        toArrayBuffer(utf8ToBytes(password)),
        'PBKDF2',
        false,
        ['deriveKey']
      );
      const aesKey = await crypto.subtle.deriveKey(
        {
          name: 'PBKDF2',
          hash: 'SHA-256',
          salt: toArrayBuffer(salt),
          iterations: DEFAULT_ITERATIONS,
        },
        baseKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt']
      );
      const cipherBuf = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(iv) },
        aesKey,
        toArrayBuffer(plainBytes)
      );
      return {
        encrypted: true,
        alg: 'pbkdf2-sha256-aes-gcm-v2',
        iterations: DEFAULT_ITERATIONS,
        salt: bytesToHex(salt),
        iv: bytesToHex(iv),
        ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
      };
    } catch {
      // Fall back to CTR+HMAC with WebCrypto PBKDF2
    }
  }

  const iv = randomBytes(16);
  const dk = await deriveKeyBytesAsync(password, salt, DEFAULT_ITERATIONS, 64);
  const encKey = dk.subarray(0, 32);
  const macKey = dk.subarray(32, 64);

  const cipherBytes = applyCtrKeystream(plainBytes, encKey, iv);
  const macInput = new Uint8Array(iv.length + cipherBytes.length);
  macInput.set(iv, 0);
  macInput.set(cipherBytes, iv.length);
  const mac = hmacSha256(macKey, macInput);
  dk.fill(0);

  return {
    encrypted: true,
    alg: 'pbkdf2-sha256-ctr-hmac-v1',
    iterations: DEFAULT_ITERATIONS,
    salt: bytesToHex(salt),
    iv: bytesToHex(iv),
    mac: bytesToHex(mac),
    ciphertext: bytesToBase64(cipherBytes),
  };
}

export function decryptTextWithPassword(
  envelope: EncryptedEnvelope,
  password: string
): string {
  if (envelope.alg === 'pbkdf2-sha256-aes-gcm-v2') {
    throw new Error('AES-GCM envelope requires asynchronous WebCrypto decryption.');
  }
  const salt = hexToBytes(envelope.salt);
  const iv = hexToBytes(envelope.iv);
  const cipherBytes = base64ToBytes(envelope.ciphertext);
  const expectedMac = hexToBytes(envelope.mac || '');

  const dk = pbkdf2Sha256(
    password,
    salt,
    envelope.iterations || LEGACY_ITERATIONS,
    64
  );
  const encKey = dk.subarray(0, 32);
  const macKey = dk.subarray(32, 64);

  const macInput = new Uint8Array(iv.length + cipherBytes.length);
  macInput.set(iv, 0);
  macInput.set(cipherBytes, iv.length);
  const actualMac = hmacSha256(macKey, macInput);

  if (!constantTimeEqual(actualMac, expectedMac)) {
    dk.fill(0);
    throw new Error('Incorrect password or corrupted encrypted data.');
  }

  const plainBytes = applyCtrKeystream(cipherBytes, encKey, iv);
  dk.fill(0);
  return bytesToUtf8(plainBytes);
}

export async function decryptTextWithPasswordAsync(
  envelope: EncryptedEnvelope,
  password: string
): Promise<string> {
  const salt = hexToBytes(envelope.salt);
  const iv = hexToBytes(envelope.iv);
  const cipherBytes = base64ToBytes(envelope.ciphertext);
  const iterations = envelope.iterations || LEGACY_ITERATIONS;

  if (envelope.alg === 'pbkdf2-sha256-aes-gcm-v2') {
    if (!hasWebCryptoSubtle()) {
      throw new Error('WebCrypto AES-GCM is required to decrypt this file in a secure context.');
    }
    try {
      const baseKey = await crypto.subtle.importKey(
        'raw',
        toArrayBuffer(utf8ToBytes(password)),
        'PBKDF2',
        false,
        ['deriveKey']
      );
      const aesKey = await crypto.subtle.deriveKey(
        {
          name: 'PBKDF2',
          hash: 'SHA-256',
          salt: toArrayBuffer(salt),
          iterations,
        },
        baseKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt']
      );
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(iv) },
        aesKey,
        toArrayBuffer(cipherBytes)
      );
      return bytesToUtf8(new Uint8Array(plainBuf));
    } catch {
      throw new Error('Incorrect password or corrupted encrypted data.');
    }
  }

  const expectedMac = hexToBytes(envelope.mac || '');
  const dk = await deriveKeyBytesAsync(password, salt, iterations, 64);
  const encKey = dk.subarray(0, 32);
  const macKey = dk.subarray(32, 64);

  const macInput = new Uint8Array(iv.length + cipherBytes.length);
  macInput.set(iv, 0);
  macInput.set(cipherBytes, iv.length);
  const actualMac = hmacSha256(macKey, macInput);

  if (!constantTimeEqual(actualMac, expectedMac)) {
    dk.fill(0);
    throw new Error('Incorrect password or corrupted encrypted data.');
  }

  const plainBytes = applyCtrKeystream(cipherBytes, encKey, iv);
  dk.fill(0);
  return bytesToUtf8(plainBytes);
}

// ---------- LocalStorage & Memory-Only Session Lock Helpers ----------

export function getStoredPortableLock(): PortableLockMetadata | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PORTABLE_LOCK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PortableLockMetadata;
    if (parsed && parsed.lockId && parsed.salt && parsed.verifier) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function isPortableLockConfigured(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.__PESOBUDGET_PORTABLE_LOCK__) return true;
  return Boolean(getStoredPortableLock());
}

export function isStorageLockedMissingKey(): boolean {
  return isPortableLockConfigured() && !hasActiveSessionDataKey();
}

export function saveStoredPortableLock(meta: PortableLockMetadata | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!meta) {
      localStorage.removeItem(PORTABLE_LOCK_STORAGE_KEY);
      localStorage.removeItem('pesobudget_portable_biometrics_v1');
      clearSessionUnlocked();
    } else {
      localStorage.setItem(PORTABLE_LOCK_STORAGE_KEY, JSON.stringify(meta));
    }
  } catch {
    // ignore storage errors
  }
}

export function markSessionUnlocked(
  lockId: string,
  password: string,
  lockMeta?: PortableLockMetadata | null,
  preUnwrappedDataKey?: Uint8Array | null
): void {
  sessionPortablePassword = password;
  sessionUnlockedLockId = lockId;

  if (preUnwrappedDataKey && preUnwrappedDataKey.length === 64) {
    if (sessionDataKey) sessionDataKey.fill(0);
    sessionDataKey = new Uint8Array(preUnwrappedDataKey);
  } else if (!sessionDataKey || sessionDataKey.length !== 64) {
    const activeMeta = lockMeta || getStoredPortableLock();
    if (
      activeMeta?.wrappedDataKey &&
      activeMeta.wrappedDataKey.alg === 'pbkdf2-sha256-ctr-hmac-v1'
    ) {
      try {
        const b64 = decryptTextWithPassword(activeMeta.wrappedDataKey, password);
        const rawKey = base64ToBytes(b64);
        if (rawKey.length === 64) {
          sessionDataKey = rawKey;
        }
      } catch {
        // leave null if unwrap failed
      }
    } else if (activeMeta && activeMeta.salt) {
      sessionDataKey = new Uint8Array(
        pbkdf2Sha256(
          password,
          hexToBytes(activeMeta.salt),
          activeMeta.iterations || LEGACY_ITERATIONS,
          64
        )
      );
    }
  }

  // Never trust or retain legacy sessionStorage unlock markers
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem(LEGACY_SESSION_UNLOCKED_KEY);
    } catch {
      // ignore
    }
  }
}

export function clearSessionUnlocked(): void {
  sessionPortablePassword = null;
  sessionUnlockedLockId = null;
  if (sessionDataKey) {
    sessionDataKey.fill(0);
    sessionDataKey = null;
  }
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem(LEGACY_SESSION_UNLOCKED_KEY);
    } catch {
      // ignore
    }
  }
}

export function isSessionUnlockedForLock(lockMeta: PortableLockMetadata): boolean {
  if (typeof window === 'undefined') return true;
  return (
    sessionUnlockedLockId === lockMeta.lockId &&
    sessionPortablePassword !== null &&
    sessionDataKey !== null &&
    sessionDataKey.length === 64
  );
}

// Clear in-memory keys immediately when closing tab, reloading, or navigating away
if (typeof window !== 'undefined') {
  const wipeMemoryKeys = () => {
    clearSessionUnlocked();
  };
  window.addEventListener('pagehide', wipeMemoryKeys);
  window.addEventListener('unload', wipeMemoryKeys);
}

// ---------- Fast DEK At-Rest Encryption for Sensitive localStorage Keys ----------

export function encryptStorageValueIfLocked(plaintext: string): string {
  if (!isPortableLockConfigured()) {
    return plaintext;
  }
  if (!sessionDataKey || sessionDataKey.length !== 64 || !sessionUnlockedLockId) {
    throw new Error('Cannot write encrypted storage while workbook is locked.');
  }

  const iv = randomBytes(16);
  const encKey = sessionDataKey.subarray(0, 32);
  const macKey = sessionDataKey.subarray(32, 64);

  const plainBytes = utf8ToBytes(plaintext);
  const cipherBytes = applyCtrKeystream(plainBytes, encKey, iv);

  const macInput = new Uint8Array(iv.length + cipherBytes.length);
  macInput.set(iv, 0);
  macInput.set(cipherBytes, iv.length);
  const mac = hmacSha256(macKey, macInput);

  const envelope: SessionEncryptedEnvelope = {
    encrypted: true,
    alg: 'dek-sha256-ctr-hmac-v1',
    lockId: sessionUnlockedLockId,
    iv: bytesToHex(iv),
    mac: bytesToHex(mac),
    ciphertext: bytesToBase64(cipherBytes),
  };

  return JSON.stringify(envelope);
}

export type StorageDecryptResult =
  | { status: 'plaintext'; value: string }
  | { status: 'decrypted'; value: string }
  | { status: 'locked' }
  | { status: 'error' };

export function decryptStorageValueIfEncrypted(rawStored: string): StorageDecryptResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawStored);
  } catch {
    return { status: 'plaintext', value: rawStored };
  }

  if (isSessionEncryptedEnvelope(parsed)) {
    if (!sessionDataKey || sessionDataKey.length !== 64) {
      return { status: 'locked' };
    }
    if (sessionUnlockedLockId && parsed.lockId !== sessionUnlockedLockId) {
      return { status: 'locked' };
    }
    try {
      const iv = hexToBytes(parsed.iv);
      const cipherBytes = base64ToBytes(parsed.ciphertext);
      const expectedMac = hexToBytes(parsed.mac);
      const encKey = sessionDataKey.subarray(0, 32);
      const macKey = sessionDataKey.subarray(32, 64);

      const macInput = new Uint8Array(iv.length + cipherBytes.length);
      macInput.set(iv, 0);
      macInput.set(cipherBytes, iv.length);
      const actualMac = hmacSha256(macKey, macInput);

      if (!constantTimeEqual(actualMac, expectedMac)) {
        return { status: 'error' };
      }

      const plainBytes = applyCtrKeystream(cipherBytes, encKey, iv);
      return { status: 'decrypted', value: bytesToUtf8(plainBytes) };
    } catch {
      return { status: 'error' };
    }
  }

  if (isEncryptedEnvelope(parsed)) {
    if (!sessionPortablePassword || parsed.alg !== 'pbkdf2-sha256-ctr-hmac-v1') {
      return { status: 'locked' };
    }
    try {
      const plain = decryptTextWithPassword(parsed, sessionPortablePassword);
      return { status: 'decrypted', value: plain };
    } catch {
      return { status: 'error' };
    }
  }

  return { status: 'plaintext', value: rawStored };
}

export function migrateSensitiveLocalStorageKeys(mode: 'encrypt' | 'decrypt'): void {
  if (typeof window === 'undefined') return;

  for (const key of SENSITIVE_STORAGE_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;

      const inspected = decryptStorageValueIfEncrypted(raw);
      if (mode === 'encrypt') {
        if (!hasActiveSessionDataKey()) return;
        if (inspected.status === 'plaintext') {
          localStorage.setItem(key, encryptStorageValueIfLocked(inspected.value));
        }
      } else {
        if (inspected.status === 'decrypted') {
          localStorage.setItem(key, inspected.value);
        }
      }
    } catch (err) {
      console.warn(`Could not ${mode} storage key ${key}:`, err);
    }
  }
}

export function applyNewPortableLockMetadata(
  newMeta: PortableLockMetadata,
  newPassword: string,
  newDataKey: Uint8Array
): void {
  if (typeof window === 'undefined') return;

  // Snapshot existing sensitive values in plaintext in memory first (in case replacing an existing lock)
  const plaintextSnapshot = new Map<string, string>();
  for (const key of SENSITIVE_STORAGE_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const inspected = decryptStorageValueIfEncrypted(raw);
      if (inspected.status === 'plaintext' || inspected.status === 'decrypted') {
        plaintextSnapshot.set(key, inspected.value);
      }
    } catch {
      // ignore individual key read failure
    }
  }

  saveStoredPortableLock(newMeta);
  markSessionUnlocked(newMeta.lockId, newPassword, newMeta, newDataKey);

  for (const key of SENSITIVE_STORAGE_KEYS) {
    try {
      const plain = plaintextSnapshot.get(key);
      if (plain !== undefined) {
        localStorage.setItem(key, encryptStorageValueIfLocked(plain));
      }
    } catch (err) {
      console.warn(`Could not re-encrypt storage key ${key}:`, err);
    }
  }
  plaintextSnapshot.clear();
}
