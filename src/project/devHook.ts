import { AudioEngine } from '@/engine/AudioEngine';
import { useDawStore } from '@/store/dawStore';
import { useDjStore } from '@/store/djStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useLibraryStore } from '@/store/libraryStore';
import { createEffect, defaultEffectState } from '@/studio/fx/registry';
import { keyboardInput } from '@/midi/keyboardInput';
import { useKeysStore } from '@/store/keysStore';
import { KeysRack } from '@/studio/keys/KeysRack';
import * as keysSession from '@/studio/keys/KeysSession';
import { StudioEngine } from '@/studio/StudioEngine';
import { renderProject } from '@/studio/render';
import { openProject, saveProject, saveProjectAs, useProjectStore } from './projectStore';
import type { MemoryStorage } from './storage';

/** Dev builds only: a handle for browser automation (Playwright) to drive and inspect the app. */
export function installDevHook(storage: MemoryStorage | undefined): void {
  (window as unknown as { __leffrel: object }).__leffrel = {
    storage,
    engine: AudioEngine.get(),
    stores: { keys: useKeysStore, daw: useDawStore, dj: useDjStore, library: useLibraryStore, instruments: useInstrumentsStore, project: useProjectStore },
    project: { save: saveProject, saveAs: saveProjectAs, open: openProject },
    fx: { createEffect, defaultEffectState },
    keys: { rack: KeysRack, input: keyboardInput, session: keysSession, studio: StudioEngine, renderProject },
  };
}
