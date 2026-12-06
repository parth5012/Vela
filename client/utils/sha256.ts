/**
 * Streaming RFC 6234 SHA-256 implementation for constant-memory hashing of
 * multi-gigabyte model files via `expo-file-system` `FileHandle.readBytes`.
 */
import { File, FileMode } from 'expo-file-system';

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const H_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const CHUNK_BYTES = 1024 * 1024;
const YIELD_INTERVAL_CHUNKS = 8;

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export class Sha256 {
  private readonly state = new Uint32Array(H_INIT);
  private readonly buffer = new Uint8Array(64);
  private readonly words = new Uint32Array(64);
  private bufferLen = 0;
  private totalBytes = 0;
  private finalized = false;

  update(chunk: Uint8Array): this {
    if (this.finalized) {
      throw new Error('Cannot update finalized Sha256 instance');
    }
    let offset = 0;
    this.totalBytes += chunk.length;

    if (this.bufferLen > 0) {
      const needed = 64 - this.bufferLen;
      const copyLen = Math.min(needed, chunk.length);
      this.buffer.set(chunk.subarray(0, copyLen), this.bufferLen);
      this.bufferLen += copyLen;
      offset += copyLen;
      if (this.bufferLen === 64) {
        this.compress(this.buffer, 0);
        this.bufferLen = 0;
      }
    }

    while (offset + 64 <= chunk.length) {
      this.compress(chunk, offset);
      offset += 64;
    }

    if (offset < chunk.length) {
      this.buffer.set(chunk.subarray(offset), 0);
      this.bufferLen = chunk.length - offset;
    }
    return this;
  }

  digestHex(): string {
    if (!this.finalized) {
      this.finalized = true;
      const totalBits = this.totalBytes * 8;
      this.buffer[this.bufferLen++] = 0x80;
      if (this.bufferLen > 56) {
        this.buffer.fill(0, this.bufferLen, 64);
        this.compress(this.buffer, 0);
        this.bufferLen = 0;
      }
      this.buffer.fill(0, this.bufferLen, 56);
      const hi = Math.floor(totalBits / 0x100000000);
      const lo = totalBits >>> 0;
      const view = new DataView(this.buffer.buffer, this.buffer.byteOffset, 64);
      view.setUint32(56, hi, false);
      view.setUint32(60, lo, false);
      this.compress(this.buffer, 0);
    }

    let out = '';
    for (let i = 0; i < 8; i++) {
      out += this.state[i].toString(16).padStart(8, '0');
    }
    return out;
  }

  private compress(block: Uint8Array, offset: number): void {
    const w = this.words;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = ((block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = this.state;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.state[0] = (this.state[0] + a) >>> 0;
    this.state[1] = (this.state[1] + b) >>> 0;
    this.state[2] = (this.state[2] + c) >>> 0;
    this.state[3] = (this.state[3] + d) >>> 0;
    this.state[4] = (this.state[4] + e) >>> 0;
    this.state[5] = (this.state[5] + f) >>> 0;
    this.state[6] = (this.state[6] + g) >>> 0;
    this.state[7] = (this.state[7] + h) >>> 0;
  }
}

/**
 * Streams raw file bytes in 1 MiB chunks and computes lowercase hex SHA-256.
 * Fails closed (throws) if the native `expo-file-system` File API cannot read the artifact.
 */
export async function hashLocalFileSha256(fileUri: string): Promise<string> {
  if (typeof File !== 'function') {
    throw new Error('Streaming file hasher unavailable: expo-file-system File API missing');
  }
  const file = new File(fileUri);
  const handle = file.open(FileMode?.ReadOnly);
  const hasher = new Sha256();
  let chunks = 0;
  try {
    while (true) {
      const chunk = handle.readBytes(CHUNK_BYTES);
      if (!chunk || chunk.length === 0) {
        break;
      }
      hasher.update(chunk);
      chunks += 1;
      if (chunks % YIELD_INTERVAL_CHUNKS === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    return hasher.digestHex();
  } finally {
    handle.close();
  }
}
