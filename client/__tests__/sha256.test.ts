import crypto from 'crypto';
import { Sha256, hashLocalFileSha256 } from '../utils/sha256';

jest.mock('expo-file-system', () => ({
  File: undefined,
}));

describe('Streaming Sha256 utility', () => {
  it('matches Node crypto sha256 on empty, short, and multi-block chunked inputs', () => {
    const cases = [
      new Uint8Array(0),
      Buffer.from('abc', 'utf8'),
      Buffer.from('The quick brown fox jumps over the lazy dog'.repeat(20), 'utf8'),
    ];

    for (const payload of cases) {
      const expected = crypto.createHash('sha256').update(payload).digest('hex');

      const single = new Sha256().update(payload).digestHex();
      expect(single).toBe(expected);

      const chunked = new Sha256();
      for (let i = 0; i < payload.length; i += 17) {
        chunked.update(payload.subarray(i, i + 17));
      }
      expect(chunked.digestHex()).toBe(expected);
    }
  });

  it('fails closed in hashLocalFileSha256 when expo-file-system File API is unavailable', async () => {
    await expect(hashLocalFileSha256('file:///missing/model.gguf')).rejects.toThrow(
      /Streaming file hasher unavailable/
    );
  });
});
