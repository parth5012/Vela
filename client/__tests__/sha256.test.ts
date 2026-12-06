import crypto from 'crypto';
import { Sha256, hashLocalFileSha256 } from '../utils/sha256';

let mockFileCtor: any = undefined;

jest.mock('expo-file-system', () => ({
  get File() {
    return mockFileCtor;
  },
  FileMode: { ReadOnly: 'r' },
}));

describe('Streaming Sha256 utility', () => {
  afterEach(() => {
    mockFileCtor = undefined;
  });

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
    mockFileCtor = undefined;
    await expect(hashLocalFileSha256('file:///missing/model.gguf')).rejects.toThrow(
      /Streaming file hasher unavailable/
    );
  });

  it('streams chunks via File.open(ReadOnly) / readBytes and closes the handle', async () => {
    const payload = Buffer.alloc(2 * 1024 * 1024 + 313, 0x5a);
    for (let i = 0; i < payload.length; i += 4099) {
      payload[i] = i & 0xff;
    }
    const expected = crypto.createHash('sha256').update(payload).digest('hex');
    const closeMock = jest.fn();
    const openMock = jest.fn();

    mockFileCtor = class MockFile {
      uri: string;
      constructor(uri: string) {
        this.uri = uri;
      }
      open(mode?: string) {
        openMock(mode);
        let offset = 0;
        return {
          readBytes(length: number) {
            if (offset >= payload.length) {
              return new Uint8Array(0);
            }
            const slice = payload.subarray(offset, Math.min(offset + length, payload.length));
            offset += slice.length;
            return new Uint8Array(slice);
          },
          close: closeMock,
        };
      }
    };

    const digest = await hashLocalFileSha256('file:///models/test.gguf');
    expect(digest).toBe(expected);
    expect(openMock).toHaveBeenCalledWith('r');
    expect(closeMock).toHaveBeenCalledTimes(1);
  });
});
