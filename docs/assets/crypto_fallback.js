/**
 * Hybrid WebCrypto + Pure-JS Fallback for SHA-256, PBKDF2-HMAC-SHA256, AES-256-GCM, and GZIP Decompression.
 * - Uses hardware-accelerated window.crypto.subtle on https:// (GitHub Pages) and http://localhost
 * - Seamlessly falls back to pure JS when opened directly via offline file:// where crypto.subtle may be disabled.
 */
(function (global) {
  "use strict";

  function b64ToBytes(b64) {
    if (typeof Buffer !== "undefined" && typeof window === "undefined") {
      return new Uint8Array(Buffer.from(b64, "base64"));
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToHex(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
    return s;
  }

  function utf8ToBytes(str) {
    return new TextEncoder().encode(str);
  }

  function bytesToUtf8(bytes) {
    return new TextDecoder("utf-8").decode(bytes);
  }

  // ==================== PURE-JS SHA-256 & PBKDF2 ====================
  const K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  function sha256Compress(state, block, offset) {
    const W = sha256Compress._W || (sha256Compress._W = new Uint32Array(64));
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      W[i] = ((block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const w15 = W[i - 15], w2 = W[i - 2];
      const s0 = (((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)) >>> 0;
      const s1 = (((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10)) >>> 0;
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let a = state[0], b = state[1], c = state[2], d = state[3];
    let e = state[4], f = state[5], g = state[6], h = state[7];
    for (let i = 0; i < 64; i++) {
      const S1 = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + K256[i] + W[i]) >>> 0;
      const S0 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    state[0] = (state[0] + a) >>> 0; state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0; state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0; state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0; state[7] = (state[7] + h) >>> 0;
  }

  function sha256Bytes(msg) {
    const state = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);
    const len = msg.length;
    const fullLen = len - (len % 64);
    for (let off = 0; off < fullLen; off += 64) sha256Compress(state, msg, off);
    const rem = len - fullLen;
    const padLen = rem < 56 ? 64 : 128;
    const tail = new Uint8Array(padLen);
    tail.set(msg.subarray(fullLen), 0);
    tail[rem] = 0x80;
    const bitHi = Math.floor((len * 8) / 0x100000000);
    const bitLo = (len * 8) >>> 0;
    const dv = new DataView(tail.buffer);
    dv.setUint32(padLen - 8, bitHi, false);
    dv.setUint32(padLen - 4, bitLo, false);
    for (let off = 0; off < padLen; off += 64) sha256Compress(state, tail, off);
    const out = new Uint8Array(32);
    const odv = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) odv.setUint32(i * 4, state[i], false);
    return out;
  }

  function pbkdf2Sha256Js(passwordBytes, saltBytes, iterations) {
    let key = passwordBytes;
    if (key.length > 64) key = sha256Bytes(key);
    const ipad = new Uint8Array(64), opad = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      const kb = i < key.length ? key[i] : 0;
      ipad[i] = kb ^ 0x36;
      opad[i] = kb ^ 0x5c;
    }
    const ipadState = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);
    const opadState = new Uint32Array(ipadState);
    sha256Compress(ipadState, ipad, 0);
    sha256Compress(opadState, opad, 0);

    function hmacPre(data, out32) {
      const st = new Uint32Array(ipadState);
      const len = data.length;
      const totalIn = 64 + len;
      const full = len - (len % 64);
      for (let off = 0; off < full; off += 64) sha256Compress(st, data, off);
      const rem = len - full;
      const padLen = rem < 56 ? 64 : 128;
      const tail = new Uint8Array(padLen);
      tail.set(data.subarray(full), 0);
      tail[rem] = 0x80;
      const dv = new DataView(tail.buffer);
      dv.setUint32(padLen - 4, totalIn * 8, false);
      for (let off = 0; off < padLen; off += 64) sha256Compress(st, tail, off);

      const ost = new Uint32Array(opadState);
      const oTail = hmacPre._oTail || (hmacPre._oTail = new Uint8Array(64));
      const odv = new DataView(oTail.buffer);
      for (let i = 0; i < 8; i++) odv.setUint32(i * 4, st[i], false);
      oTail[32] = 0x80;
      for (let i = 33; i < 60; i++) oTail[i] = 0;
      odv.setUint32(60, (64 + 32) * 8, false);
      sha256Compress(ost, oTail, 0);

      for (let i = 0; i < 8; i++) out32[i] = ost[i];
    }

    // Single 32-byte block (block index = 1)
    const saltBlock = new Uint8Array(saltBytes.length + 4);
    saltBlock.set(saltBytes, 0);
    saltBlock[saltBytes.length + 3] = 1;

    const u = new Uint32Array(8);
    const t = new Uint32Array(8);
    const uBytes = new Uint8Array(32);
    const uView = new DataView(uBytes.buffer);

    hmacPre(saltBlock, u);
    t.set(u);

    for (let iter = 1; iter < iterations; iter++) {
      for (let i = 0; i < 8; i++) uView.setUint32(i * 4, u[i], false);
      hmacPre(uBytes, u);
      for (let i = 0; i < 8; i++) t[i] ^= u[i];
    }

    const dk = new Uint8Array(32);
    const dkView = new DataView(dk.buffer);
    for (let i = 0; i < 8; i++) dkView.setUint32(i * 4, t[i], false);
    return dk;
  }

  // ==================== PURE-JS AES-256-GCM ====================
  const SBOX = new Uint8Array(256);
  const RCON = new Uint8Array([0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);
  const T0 = new Uint32Array(256), T1 = new Uint32Array(256), T2 = new Uint32Array(256), T3 = new Uint32Array(256);
  (function initAesTables() {
    const p = new Uint8Array(256), q = new Uint8Array(256);
    let x = 1;
    for (let i = 0; i < 255; i++) {
      p[i] = x;
      q[x] = i;
      x ^= (x << 1) ^ (x & 0x80 ? 0x11b : 0);
    }
    p[255] = 1;
    SBOX[0] = 0x63;
    for (let i = 1; i < 256; i++) {
      let y = p[255 - q[i]];
      let s = y;
      for (let r = 0; r < 4; r++) {
        y = ((y << 1) | (y >>> 7)) & 0xff;
        s ^= y;
      }
      SBOX[i] = s ^ 0x63;
    }
    for (let i = 0; i < 256; i++) {
      const s = SBOX[i];
      const s2 = (s << 1) ^ (s & 0x80 ? 0x11b : 0);
      const s3 = s2 ^ s;
      T0[i] = ((s2 << 24) | (s << 16) | (s << 8) | s3) >>> 0;
      T1[i] = ((s3 << 24) | (s2 << 16) | (s << 8) | s) >>> 0;
      T2[i] = ((s << 24) | (s3 << 16) | (s2 << 8) | s) >>> 0;
      T3[i] = ((s << 24) | (s << 16) | (s3 << 8) | s2) >>> 0;
    }
  })();

  function aes256ExpandKey(key32) {
    const rk = new Uint32Array(60);
    const dv = new DataView(key32.buffer, key32.byteOffset, 32);
    for (let i = 0; i < 8; i++) rk[i] = dv.getUint32(i * 4, false);
    for (let i = 8; i < 60; i++) {
      let tmp = rk[i - 1];
      if (i % 8 === 0) {
        tmp = (
          (SBOX[(tmp >>> 16) & 0xff] << 24) |
          (SBOX[(tmp >>> 8) & 0xff] << 16) |
          (SBOX[tmp & 0xff] << 8) |
          SBOX[tmp >>> 24]
        ) ^ (RCON[i / 8] << 24);
      } else if (i % 8 === 4) {
        tmp = (
          (SBOX[tmp >>> 24] << 24) |
          (SBOX[(tmp >>> 16) & 0xff] << 16) |
          (SBOX[(tmp >>> 8) & 0xff] << 8) |
          SBOX[tmp & 0xff]
        );
      }
      rk[i] = (rk[i - 8] ^ tmp) >>> 0;
    }
    return rk;
  }

  function aes256EncryptBlock(rk, in16, out16) {
    let s0 = ((in16[0] << 24) | (in16[1] << 16) | (in16[2] << 8) | in16[3]) ^ rk[0];
    let s1 = ((in16[4] << 24) | (in16[5] << 16) | (in16[6] << 8) | in16[7]) ^ rk[1];
    let s2 = ((in16[8] << 24) | (in16[9] << 16) | (in16[10] << 8) | in16[11]) ^ rk[2];
    let s3 = ((in16[12] << 24) | (in16[13] << 16) | (in16[14] << 8) | in16[15]) ^ rk[3];
    let r = 4;
    for (let round = 1; round < 14; round++) {
      const t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 0xff] ^ T2[(s2 >>> 8) & 0xff] ^ T3[s3 & 0xff] ^ rk[r++];
      const t1 = T0[s1 >>> 24] ^ T1[(s2 >>> 16) & 0xff] ^ T2[(s3 >>> 8) & 0xff] ^ T3[s0 & 0xff] ^ rk[r++];
      const t2 = T0[s2 >>> 24] ^ T1[(s3 >>> 16) & 0xff] ^ T2[(s0 >>> 8) & 0xff] ^ T3[s1 & 0xff] ^ rk[r++];
      const t3 = T0[s3 >>> 24] ^ T1[(s0 >>> 16) & 0xff] ^ T2[(s1 >>> 8) & 0xff] ^ T3[s2 & 0xff] ^ rk[r++];
      s0 = t0; s1 = t1; s2 = t2; s3 = t3;
    }
    const f0 = ((SBOX[s0 >>> 24] << 24) | (SBOX[(s1 >>> 16) & 0xff] << 16) | (SBOX[(s2 >>> 8) & 0xff] << 8) | SBOX[s3 & 0xff]) ^ rk[56];
    const f1 = ((SBOX[s1 >>> 24] << 24) | (SBOX[(s2 >>> 16) & 0xff] << 16) | (SBOX[(s3 >>> 8) & 0xff] << 8) | SBOX[s0 & 0xff]) ^ rk[57];
    const f2 = ((SBOX[s2 >>> 24] << 24) | (SBOX[(s3 >>> 16) & 0xff] << 16) | (SBOX[(s0 >>> 8) & 0xff] << 8) | SBOX[s1 & 0xff]) ^ rk[58];
    const f3 = ((SBOX[s3 >>> 24] << 24) | (SBOX[(s0 >>> 16) & 0xff] << 16) | (SBOX[(s1 >>> 8) & 0xff] << 8) | SBOX[s2 & 0xff]) ^ rk[59];
    out16[0] = f0 >>> 24; out16[1] = (f0 >>> 16) & 0xff; out16[2] = (f0 >>> 8) & 0xff; out16[3] = f0 & 0xff;
    out16[4] = f1 >>> 24; out16[5] = (f1 >>> 16) & 0xff; out16[6] = (f1 >>> 8) & 0xff; out16[7] = f1 & 0xff;
    out16[8] = f2 >>> 24; out16[9] = (f2 >>> 16) & 0xff; out16[10] = (f2 >>> 8) & 0xff; out16[11] = f2 & 0xff;
    out16[12] = f3 >>> 24; out16[13] = (f3 >>> 16) & 0xff; out16[14] = (f3 >>> 8) & 0xff; out16[15] = f3 & 0xff;
  }

  // Fast 4-bit Shoup table GHASH for AES-GCM authentication check
  function buildGhashTable(HBytes) {
    const M = new Array(16);
    const dv = new DataView(HBytes.buffer, HBytes.byteOffset, 16);
    const h0 = dv.getUint32(0, false), h1 = dv.getUint32(4, false), h2 = dv.getUint32(8, false), h3 = dv.getUint32(12, false);
    M[0] = new Uint32Array([0, 0, 0, 0]);
    M[8] = new Uint32Array([h0, h1, h2, h3]);
    for (let i = 4; i >= 1; i >>= 1) {
      const prev = M[i << 1];
      const lsb = prev[3] & 1;
      M[i] = new Uint32Array([
        ((prev[0] >>> 1) ^ (lsb ? 0xe1000000 : 0)) >>> 0,
        ((prev[1] >>> 1) | (prev[0] << 31)) >>> 0,
        ((prev[2] >>> 1) | (prev[1] << 31)) >>> 0,
        ((prev[3] >>> 1) | (prev[2] << 31)) >>> 0,
      ]);
    }
    for (let i = 2; i < 16; i <<= 1) {
      for (let j = 1; j < i; j++) {
        const a = M[i], b = M[j];
        M[i + j] = new Uint32Array([(a[0] ^ b[0]) >>> 0, (a[1] ^ b[1]) >>> 0, (a[2] ^ b[2]) >>> 0, (a[3] ^ b[3]) >>> 0]);
      }
    }
    return M;
  }

  const RED4 = new Uint16Array([
    0x0000, 0x1c20, 0x3840, 0x2460, 0x7080, 0x6ca0, 0x48c0, 0x54e0,
    0xe100, 0xfd20, 0xd940, 0xc560, 0x9180, 0x8da0, 0xa9c0, 0xb5e0,
  ]);

  function ghashMul(X, M) {
    let z0 = 0, z1 = 0, z2 = 0, z3 = 0;
    for (let i = 15; i >= 0; i--) {
      const b = X[i];
      let lo = b & 0x0f;
      let rem = z3 & 0x0f;
      z3 = ((z3 >>> 4) | (z2 << 28)) >>> 0;
      z2 = ((z2 >>> 4) | (z1 << 28)) >>> 0;
      z1 = ((z1 >>> 4) | (z0 << 28)) >>> 0;
      z0 = ((z0 >>> 4) ^ (RED4[rem] << 16)) >>> 0;
      let m = M[lo];
      z0 = (z0 ^ m[0]) >>> 0; z1 = (z1 ^ m[1]) >>> 0; z2 = (z2 ^ m[2]) >>> 0; z3 = (z3 ^ m[3]) >>> 0;

      let hi = b >>> 4;
      rem = z3 & 0x0f;
      z3 = ((z3 >>> 4) | (z2 << 28)) >>> 0;
      z2 = ((z2 >>> 4) | (z1 << 28)) >>> 0;
      z1 = ((z1 >>> 4) | (z0 << 28)) >>> 0;
      z0 = ((z0 >>> 4) ^ (RED4[rem] << 16)) >>> 0;
      m = M[hi];
      z0 = (z0 ^ m[0]) >>> 0; z1 = (z1 ^ m[1]) >>> 0; z2 = (z2 ^ m[2]) >>> 0; z3 = (z3 ^ m[3]) >>> 0;
    }
    X[0] = z0 >>> 24; X[1] = (z0 >>> 16) & 0xff; X[2] = (z0 >>> 8) & 0xff; X[3] = z0 & 0xff;
    X[4] = z1 >>> 24; X[5] = (z1 >>> 16) & 0xff; X[6] = (z1 >>> 8) & 0xff; X[7] = z1 & 0xff;
    X[8] = z2 >>> 24; X[9] = (z2 >>> 16) & 0xff; X[10] = (z2 >>> 8) & 0xff; X[11] = z2 & 0xff;
    X[12] = z3 >>> 24; X[13] = (z3 >>> 16) & 0xff; X[14] = (z3 >>> 8) & 0xff; X[15] = z3 & 0xff;
  }

  function aes256GcmDecryptJs(key32, iv12, ctAndTag) {
    if (ctAndTag.length < 16) throw new Error("Ciphertext too short");
    const ctLen = ctAndTag.length - 16;
    const rk = aes256ExpandKey(key32);

    const H = new Uint8Array(16);
    aes256EncryptBlock(rk, H, H);
    const M = buildGhashTable(H);

    // GHASH over ciphertext (no AAD)
    const X = new Uint8Array(16);
    const full = ctLen - (ctLen % 16);
    for (let off = 0; off < full; off += 16) {
      for (let i = 0; i < 16; i++) X[i] ^= ctAndTag[off + i];
      ghashMul(X, M);
    }
    if (ctLen > full) {
      for (let i = 0; i < ctLen - full; i++) X[i] ^= ctAndTag[full + i];
      ghashMul(X, M);
    }
    // Length block: 64-bit AAD bitlen (0) || 64-bit CT bitlen
    const bitHi = Math.floor((ctLen * 8) / 0x100000000);
    const bitLo = (ctLen * 8) >>> 0;
    const lenBlk = new Uint8Array(16);
    const ldv = new DataView(lenBlk.buffer);
    ldv.setUint32(8, bitHi, false);
    ldv.setUint32(12, bitLo, false);
    for (let i = 0; i < 16; i++) X[i] ^= lenBlk[i];
    ghashMul(X, M);

    const J0 = new Uint8Array(16);
    J0.set(iv12, 0);
    J0[15] = 1;
    const S = new Uint8Array(16);
    aes256EncryptBlock(rk, J0, S);

    let diff = 0;
    for (let i = 0; i < 16; i++) diff |= (X[i] ^ S[i]) ^ ctAndTag[ctLen + i];
    if (diff !== 0) throw new Error("AUTH_FAILED");

    // Decrypt CTR starting at counter = 2
    const out = new Uint8Array(ctLen);
    const ctr = new Uint8Array(16);
    ctr.set(iv12, 0);
    const cdv = new DataView(ctr.buffer);
    let counterVal = 2;
    const ks = new Uint8Array(16);
    for (let off = 0; off < ctLen; off += 16) {
      cdv.setUint32(12, counterVal++, false);
      aes256EncryptBlock(rk, ctr, ks);
      const chunk = Math.min(16, ctLen - off);
      for (let i = 0; i < chunk; i++) out[off + i] = ctAndTag[off + i] ^ ks[i];
    }
    return out;
  }

  // ==================== UNIFIED ASYNC API ====================
  function hasSubtle() {
    return typeof global.crypto !== "undefined" && !!global.crypto.subtle && !global.__FORCE_PURE_JS_CRYPTO;
  }

  async function deriveKeyBytes(passwordStr, saltB64, iterations) {
    const salt = typeof saltB64 === "string" ? b64ToBytes(saltB64) : saltB64;
    const pwBytes = utf8ToBytes(passwordStr);
    if (hasSubtle()) {
      const baseKey = await global.crypto.subtle.importKey("raw", pwBytes, "PBKDF2", false, ["deriveBits"]);
      const bits = await global.crypto.subtle.deriveBits(
        { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
        baseKey,
        256
      );
      return new Uint8Array(bits);
    }
    return pbkdf2Sha256Js(pwBytes, salt, iterations);
  }

  async function decryptGcmB64(keyBytes32, payloadB64) {
    const raw = b64ToBytes(payloadB64);
    const iv = raw.subarray(0, 12);
    const ctTag = raw.subarray(12);
    if (hasSubtle()) {
      const cKey = await global.crypto.subtle.importKey("raw", keyBytes32, { name: "AES-GCM" }, false, ["decrypt"]);
      const dec = await global.crypto.subtle.decrypt({ name: "AES-GCM", iv }, cKey, ctTag);
      return new Uint8Array(dec);
    }
    return aes256GcmDecryptJs(keyBytes32, iv, ctTag);
  }

  async function gunzipBytes(gzBytes) {
    if (typeof DecompressionStream !== "undefined") {
      const ds = new DecompressionStream("gzip");
      const blob = new Blob([gzBytes]);
      const stream = blob.stream().pipeThrough(ds);
      const ab = await new Response(stream).arrayBuffer();
      return new Uint8Array(ab);
    }
    // Node.js fallback for CLI testing
    if (typeof process !== "undefined" && process.versions?.node) {
      const zlib = await import("node:zlib");
      return new Uint8Array(zlib.gunzipSync(gzBytes));
    }
    throw new Error("브라우저가 GZIP 압축 해제를 지원하지 않습니다. 최신 Chrome/Safari/Edge를 사용해 주세요.");
  }

  async function decryptJsonGzip(keyBytes32, payloadB64) {
    const gz = await decryptGcmB64(keyBytes32, payloadB64);
    const plain = await gunzipBytes(gz);
    return JSON.parse(bytesToUtf8(plain));
  }

  function sha256Hex(bytes) {
    return bytesToHex(sha256Bytes(bytes));
  }

  global.SSCrypto = {
    b64ToBytes,
    bytesToUtf8,
    sha256Hex,
    deriveKeyBytes,
    decryptGcmB64,
    decryptJsonGzip,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
