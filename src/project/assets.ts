import { decodeWav, encodeAudioBuffer } from '@/engine/wav';
import type { AssetEntry } from './format';

/**
 * Content-addressed audio assets. An AudioBuffer gets an id from the
 * SHA-256 of its float WAV encoding, computed once per buffer (buffers are
 * never mutated after creation), so re-saving a project only writes audio
 * the folder doesn't have yet and unchanged audio is never re-encoded.
 */

interface Known {
  id: string;
  file: string;
}

const known = new WeakMap<AudioBuffer, Known>();

const slug = (name: string) =>
  name
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/[^A-Za-z0-9 _.\-()]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || 'audio';

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Lossless encoding used for every project asset: 32-bit float WAV. */
export const encodeAsset = (buffer: AudioBuffer): ArrayBuffer => encodeAudioBuffer(buffer, 32);

export interface PreparedAsset {
  id: string;
  entry: AssetEntry;
  /** Encoded bytes, when they had to be computed (null for buffers identified on an earlier save). */
  data: ArrayBuffer | null;
  buffer: AudioBuffer;
}

/** Collects the distinct buffers a project references, in first-seen order. */
export class AssetCollector {
  private readonly byBuffer = new Map<AudioBuffer, { name: string; key: string }>();
  private counter = 0;

  /** Returns a provisional key; final ids come from `prepare()`. */
  add(buffer: AudioBuffer, name: string): string {
    const existing = this.byBuffer.get(buffer);
    if (existing) return existing.key;
    const key = `pending:${this.counter++}`;
    this.byBuffer.set(buffer, { name, key });
    return key;
  }

  get size(): number {
    return this.byBuffer.size;
  }

  /**
   * Hashes every buffer (once per buffer, ever) and returns the assets with
   * a map from provisional keys to final ids. Identical audio held in two
   * different buffers collapses to one asset.
   */
  async prepare(onProgress?: (done: number, total: number) => void): Promise<{ assets: PreparedAsset[]; ids: Map<string, string> }> {
    const ids = new Map<string, string>();
    const assets = new Map<string, PreparedAsset>();
    let done = 0;
    for (const [buffer, { name, key }] of this.byBuffer) {
      let info = known.get(buffer);
      let data: ArrayBuffer | null = null;
      if (!info) {
        data = encodeAsset(buffer);
        const hash = (await sha256Hex(data)).slice(0, 16);
        info = { id: hash, file: `${hash}-${slug(name)}.wav` };
        known.set(buffer, info);
      }
      ids.set(key, info.id);
      if (!assets.has(info.id)) {
        assets.set(info.id, {
          id: info.id,
          data,
          buffer,
          entry: { file: info.file, name, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels, length: buffer.length },
        });
      }
      onProgress?.(++done, this.byBuffer.size);
    }
    return { assets: [...assets.values()], ids };
  }
}

/** Rebuilds an AudioBuffer from a project asset, and remembers its id so the next save skips it. */
export function decodeAsset(id: string, entry: AssetEntry, data: ArrayBuffer): AudioBuffer {
  const decoded = decodeWav(data);
  const channels = decoded.channels.length;
  const length = decoded.channels[0]?.length ?? 0;
  if (length === 0) throw new Error(`${entry.file} is empty`);
  const buffer = new AudioBuffer({ length, numberOfChannels: channels, sampleRate: decoded.sampleRate });
  decoded.channels.forEach((data, c) => buffer.copyToChannel(data, c));
  known.set(buffer, { id, file: entry.file });
  return buffer;
}
