import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isAssetFileName, listAssets, readAsset, readProjectJson, RecentProjects, resolveProjectDir, uniqueFolder, writeAsset, writeProjectJson } from '../electron/projectFiles';
import { MasterClock } from '@/engine/MasterClock';
import type { Deck } from '@/engine/Deck';
import { decodeWav, encodeWav } from '@/engine/wav';
import { addInsert, formatParam, moveInsert, removeInsert, setInsertParam, toggleInsertBypass } from '@/studio/fx/chain';
import { DELAY_DIVISIONS, delaySeconds, generateImpulse, saturationCurve } from '@/studio/fx/effects';
import { EFFECT_DEFINITIONS, EFFECT_TYPES, defaultEffectState, normalizeEffectState } from '@/studio/fx/registry';
import { defaultMixer } from '@/studio/model';
import { MemoryStorage } from '@/project/storage';

// ======================================================================= FX rack

describe('FX chain helpers', () => {
  it('adds, reorders, bypasses and removes inserts immutably', () => {
    let chain = addInsert([], 'reverb');
    chain = addInsert(chain, 'delay');
    chain = addInsert(chain, 'filter');
    expect(chain.map((fx) => fx.type)).toEqual(['reverb', 'delay', 'filter']);
    const before = chain;
    chain = moveInsert(chain, chain[2]!.id, 0);
    expect(chain.map((fx) => fx.type)).toEqual(['filter', 'reverb', 'delay']);
    expect(before.map((fx) => fx.type)).toEqual(['reverb', 'delay', 'filter']);
    chain = toggleInsertBypass(chain, chain[1]!.id);
    expect(chain[1]!.bypass).toBe(true);
    chain = removeInsert(chain, chain[0]!.id);
    expect(chain.map((fx) => fx.type)).toEqual(['reverb', 'delay']);
  });

  it('clamps and steps parameters to their spec', () => {
    const chain = addInsert([], 'filter');
    const id = chain[0]!.id;
    expect(setInsertParam(chain, id, 'cutoff', 1e9)[0]!.params.cutoff).toBe(20000);
    expect(setInsertParam(chain, id, 'cutoff', -5)[0]!.params.cutoff).toBe(20);
    expect(setInsertParam(chain, id, 'mode', 2.7)[0]!.params.mode).toBe(3);
    expect(formatParam('filter', 'cutoff', 1500)).toMatch(/1\.5 ?k/i);
  });

  it('normalizes saved effect state (defaults, clamping, unknown keys, unknown types)', () => {
    const fx = normalizeEffectState({ id: 'x', type: 'reverb', bypass: false, params: { decay: 999, bogus: 3 } });
    expect(fx!.params.decay).toBe(10);
    expect(fx!.params).not.toHaveProperty('bogus');
    expect(fx!.params.mix).toBe(0.3);
    expect(normalizeEffectState({ id: 'y', type: 'nope' as never, bypass: false, params: {} })).toBeNull();
  });

  it('every effect has defaults inside its ranges and a wet/dry mix', () => {
    for (const type of EFFECT_TYPES) {
      const def = EFFECT_DEFINITIONS[type];
      const state = defaultEffectState(type);
      expect(def.params.some((p) => p.key === 'mix')).toBe(true);
      for (const p of def.params) {
        expect(state.params[p.key]).toBeGreaterThanOrEqual(p.min);
        expect(state.params[p.key]).toBeLessThanOrEqual(p.max);
      }
    }
  });

  it('new mixers start with an empty insert chain', () => {
    expect(defaultMixer().inserts).toEqual([]);
  });
});

describe('FX DSP helpers', () => {
  it('beat-synced delay follows the tempo', () => {
    const quarter = DELAY_DIVISIONS.findIndex((d) => d.label === '1/4');
    const params = { sync: 1, division: quarter, time: 300 };
    expect(delaySeconds(params, 120)).toBeCloseTo(0.5, 6);
    expect(delaySeconds(params, 60)).toBeCloseTo(1, 6);
    expect(delaySeconds({ ...params, sync: 0 }, 120)).toBeCloseTo(0.3, 6);
    expect(delaySeconds({ sync: 1, division: 0, time: 1 }, 20)).toBeLessThanOrEqual(4.9);
  });

  it('reverb impulse decays by ~60 dB over the decay time and is normalized', () => {
    let seed = 1;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const sr = 22050;
    const [left, right] = generateImpulse(sr, 1, 0.2, random);
    expect(left.length).toBeGreaterThan(sr * 0.9);
    const rms = (a: Float32Array, from: number, to: number) => Math.sqrt(a.slice(from, to).reduce((s, v) => s + v * v, 0) / (to - from));
    const head = rms(left, 0, sr * 0.05);
    const tail = rms(left, sr * 0.9, sr * 0.95);
    expect(20 * Math.log10(tail / head)).toBeLessThan(-40);
    const peak = Math.max(...left.map(Math.abs), ...right.map(Math.abs));
    expect(peak).toBeLessThanOrEqual(1);
    expect(left.every(Number.isFinite)).toBe(true);
  });

  it('saturation curves are bounded, odd and monotonic', () => {
    for (const character of [0, 1, 2]) {
      const curve = saturationCurve(character, 1025);
      expect(Math.max(...curve.map(Math.abs))).toBeLessThanOrEqual(1);
      expect(curve[512]).toBeCloseTo(0, 3);
      for (let i = 1; i < curve.length; i++) expect(curve[i]!).toBeGreaterThanOrEqual(curve[i - 1]! - 1e-6);
    }
  });
});

// ======================================================================= Master clock

class FakeCtx {
  currentTime = 0;
}

function fakeDeck(bpm: number) {
  const deck = {
    snapshot: { loaded: true, bpm, playing: true, index: 0 },
    rate: 1,
    get currentBpm() {
      return deck.snapshot.bpm * deck.rate;
    },
    beatAt: () => 8,
    syncTo(target: number) {
      deck.rate = target / deck.snapshot.bpm;
    },
    setMaster() {},
  };
  return deck;
}

describe('MasterClock', () => {
  it('Deck mode: the master deck tempo is the clock tempo, and DAW tempo edits move the deck', () => {
    const ctx = new FakeCtx();
    const clock = new MasterClock(ctx as unknown as BaseAudioContext);
    const tempos: number[] = [];
    clock.onTempo((bpm) => tempos.push(bpm));
    const deck = fakeDeck(124);
    clock.setMasterDeck(deck as unknown as Deck);
    expect(clock.mode).toBe('deck');
    expect(clock.bpm).toBe(124);
    deck.rate = 1.05; // tempo fader moved
    expect(clock.bpm).toBeCloseTo(130.2, 6);
    clock.setBpm(128, 'daw');
    expect(deck.currentBpm).toBeCloseTo(128, 6);
    expect(clock.status().source).toBe('Deck 1');
  });

  it('DAW mode: the clock follows the DAW tempo and ignores the deck', () => {
    const ctx = new FakeCtx();
    const clock = new MasterClock(ctx as unknown as BaseAudioContext);
    clock.setMasterDeck(fakeDeck(124) as unknown as Deck);
    clock.setMode('daw');
    clock.setBpm(100, 'daw');
    expect(clock.bpm).toBe(100);
    clock.setTransport({ playing: true, beatAtTime: (t) => t * 2 });
    expect(clock.beatAtTime(3)).toBe(6);
    expect(clock.running).toBe(true);
    expect(clock.status().source).toBe('DAW');
  });

  it('Free mode: DAW tempo changes do not touch the clock', () => {
    const ctx = new FakeCtx();
    const clock = new MasterClock(ctx as unknown as BaseAudioContext);
    clock.setMode('free');
    clock.setBpm(90, 'user');
    clock.setBpm(150, 'daw');
    expect(clock.bpm).toBe(90);
  });

  it('keeps the beat continuous across a mode change', () => {
    const ctx = new FakeCtx();
    const clock = new MasterClock(ctx as unknown as BaseAudioContext);
    clock.setMode('daw');
    clock.setBpm(120);
    clock.startTransport(0);
    ctx.currentTime = 2; // 4 beats at 120
    expect(clock.beat).toBeCloseTo(4, 6);
    clock.setMode('free');
    expect(clock.beat).toBeCloseTo(4, 6);
    ctx.currentTime = 2.5;
    expect(clock.beat).toBeCloseTo(5, 6);
  });
});

// ======================================================================= WAV

describe('WAV codec', () => {
  it('round-trips 32-bit float exactly and keeps the sample rate', () => {
    const l = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 7) * 0.9);
    const r = Float32Array.from({ length: 1000 }, (_, i) => Math.cos(i / 5) * 0.4);
    const decoded = decodeWav(encodeWav([l, r], 44100, 32));
    expect(decoded.sampleRate).toBe(44100);
    expect(decoded.channels).toHaveLength(2);
    expect(Array.from(decoded.channels[0]!)).toEqual(Array.from(l));
    expect(Array.from(decoded.channels[1]!)).toEqual(Array.from(r));
  });

  it('decodes 16 and 24-bit PCM within quantization error', () => {
    const l = Float32Array.from({ length: 500 }, (_, i) => Math.sin(i / 3) * 0.7);
    for (const depth of [16, 24] as const) {
      const decoded = decodeWav(encodeWav([l], 48000, depth));
      const err = Math.max(...decoded.channels[0]!.map((v, i) => Math.abs(v - l[i]!)));
      expect(err).toBeLessThan(depth === 16 ? 1e-4 : 1e-6);
    }
  });

  it('rejects data that is not a WAV file', () => {
    expect(() => decodeWav(new ArrayBuffer(64))).toThrow();
  });
});

// ======================================================================= Project folders

const PROJECT = (extra: object = {}) => JSON.stringify({ format: 'leffrel-project', version: 1, ...extra });
const ASSET_A = '0123456789abcdef-Kick.wav';
const ASSET_B = 'fedcba9876543210-Vocal stem.wav';

describe('project folders (electron/projectFiles)', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'leffrel-'));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('validates asset names (no traversal, content-addressed pattern only)', () => {
    expect(isAssetFileName(ASSET_A)).toBe(true);
    expect(isAssetFileName('../evil.wav')).toBe(false);
    expect(isAssetFileName('0123456789abcdef-../../x.wav')).toBe(false);
    expect(isAssetFileName('notes.txt')).toBe(false);
  });

  it('writes assets and project.json, prunes unreferenced audio, and reads it back', async () => {
    const dir = path.join(root, 'My Set');
    await writeAsset(dir, ASSET_A, new Uint8Array([1, 2, 3]));
    await writeAsset(dir, ASSET_B, new Uint8Array([4, 5]));
    await fs.writeFile(path.join(dir, 'audio', 'user-notes.wav'), 'keep me');
    await writeProjectJson(dir, PROJECT({ name: 'v1' }), [ASSET_A, ASSET_B]);
    expect((await listAssets(dir)).sort()).toEqual([ASSET_A, ASSET_B].sort());

    await writeProjectJson(dir, PROJECT({ name: 'v2' }), [ASSET_A]);
    expect(await listAssets(dir)).toEqual([ASSET_A]);
    // Files that don't follow the asset pattern are never deleted.
    expect(await fs.readFile(path.join(dir, 'audio', 'user-notes.wav'), 'utf8')).toBe('keep me');
    expect(JSON.parse(await readProjectJson(dir)).name).toBe('v2');
    expect(Array.from(await readAsset(dir, ASSET_A))).toEqual([1, 2, 3]);
    expect(await fs.readdir(dir)).not.toContain('.project.json.saving');
  });

  it('refuses project.json that references missing audio or is not a project', async () => {
    const dir = path.join(root, 'Broken');
    await expect(writeProjectJson(dir, PROJECT(), [ASSET_A])).rejects.toThrow(/Missing asset/);
    await expect(writeProjectJson(dir, '{"format":"other"}', [])).rejects.toThrow(/not a Leffrel/);
  });

  it('resolves a project from its folder or its project.json', async () => {
    const dir = path.join(root, 'Set');
    await writeProjectJson(dir, PROJECT(), []);
    expect(await resolveProjectDir(dir)).toBe(dir);
    expect(await resolveProjectDir(path.join(dir, 'project.json'))).toBe(dir);
    await fs.mkdir(path.join(root, 'Empty'));
    await expect(resolveProjectDir(path.join(root, 'Empty'))).rejects.toThrow(/not a Leffrel project/);
  });

  it('picks a free folder name', async () => {
    await fs.mkdir(path.join(root, 'Set'));
    expect(path.basename(await uniqueFolder(root, 'Set'))).toBe('Set 2');
    expect(path.basename(await uniqueFolder(root, 'A/B:C'))).toBe('A_B_C');
  });

  it('keeps a recent list, newest first, without duplicates or deleted projects', async () => {
    const recent = new RecentProjects(path.join(root, 'state', 'recent.json'), 3);
    const dirs = ['A', 'B', 'C', 'D'].map((n) => path.join(root, n));
    for (const d of dirs) await writeProjectJson(d, PROJECT(), []);
    for (const [i, d] of dirs.entries()) await recent.add(d, 1000 + i);
    await recent.add(dirs[1]!, 5000);
    let list = await recent.list();
    expect(list.map((r) => r.name)).toEqual(['B', 'D', 'C']);
    await fs.rm(dirs[3]!, { recursive: true });
    list = await recent.list();
    expect(list.map((r) => r.name)).toEqual(['B', 'C']);
  });
});

describe('MemoryStorage (renderer storage used by tests / automation)', () => {
  it('saves, prunes and reopens like a folder', async () => {
    const storage = new MemoryStorage();
    storage.nextSaveName = 'Gig';
    const location = (await storage.chooseSaveLocation())!;
    await storage.writeAsset(location, ASSET_A, new Uint8Array([9]).buffer);
    await storage.writeProject(location, PROJECT(), [ASSET_A]);
    await expect(storage.writeProject(location, PROJECT(), [ASSET_B])).rejects.toThrow(/Missing/);
    const opened = await storage.open(location.path);
    expect(opened?.location.name).toBe('Gig');
    expect(new Uint8Array(await storage.readAsset(location, ASSET_A))[0]).toBe(9);
    expect((await storage.recent()).map((r) => r.name)).toEqual(['Gig']);
  });
});
