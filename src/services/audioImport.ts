import { AudioEngine } from '@/engine/AudioEngine';
import { AUDIO_EXTENSIONS, type AudioFileRef } from '@shared/ipc';
import { notify } from '@/store/appStore';
import { newId, useLibraryStore, type LibraryItem } from '@/store/libraryStore';

export interface ImportedAudio {
  name: string;
  /** Absolute path when imported through Electron (lets the backend read it directly). */
  path?: string;
  /** Raw file for browser mode, where the backend needs an upload. */
  file?: File;
  buffer: AudioBuffer;
}

const bridge = () => window.leffrel;
const stripExtension = (name: string) => name.replace(/\.[^.]+$/, '');

/** Splits "Artist - Title" file names. */
export function parseTitle(fileName: string): { title: string; artist?: string } {
  const base = stripExtension(fileName);
  const parts = base.split(' - ');
  if (parts.length >= 2) return { artist: parts[0]!.trim(), title: parts.slice(1).join(' - ').trim() };
  return { title: base };
}

async function decodeRef(ref: AudioFileRef): Promise<ImportedAudio> {
  const data = await bridge()!.fs.readFile(ref.path);
  const buffer = await AudioEngine.get().decode(data);
  return { name: ref.name, path: ref.path, buffer };
}

async function decodeFile(file: File): Promise<ImportedAudio> {
  const buffer = await AudioEngine.get().decode(await file.arrayBuffer());
  return { name: file.name, file, buffer };
}

function pickFilesInBrowser(multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multiple;
    input.accept = AUDIO_EXTENSIONS.map((e) => `.${e}`).join(',');
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.click();
  });
}

/** Opens a file picker (native dialog in Electron) and decodes the chosen audio. */
export async function pickAudio(multiple = true): Promise<ImportedAudio[]> {
  await AudioEngine.get().init();
  const results: ImportedAudio[] = [];
  if (bridge()) {
    const refs = await bridge()!.fs.openAudioFiles({ multiple });
    for (const ref of refs) {
      try {
        results.push(await decodeRef(ref));
      } catch (error) {
        notify('error', `Could not decode ${ref.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } else {
    for (const file of await pickFilesInBrowser(multiple)) {
      try {
        results.push(await decodeFile(file));
      } catch (error) {
        notify('error', `Could not decode ${file.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return results;
}

/** Decodes files dropped onto the window (registers their paths with Electron for backend access). */
export async function importDropped(files: FileList | File[]): Promise<ImportedAudio[]> {
  await AudioEngine.get().init();
  const results: ImportedAudio[] = [];
  for (const file of Array.from(files)) {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!(AUDIO_EXTENSIONS as readonly string[]).includes(ext)) continue;
    try {
      const ref = bridge() ? await bridge()!.fs.registerDroppedFile(file) : null;
      const decoded = await decodeFile(file);
      results.push({ ...decoded, path: ref?.path });
    } catch (error) {
      notify('error', `Could not decode ${file.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return results;
}

export function addToLibrary(audio: ImportedAudio): LibraryItem {
  const { title, artist } = parseTitle(audio.name);
  return useLibraryStore.getState().add({
    id: newId('track'),
    kind: 'track',
    title,
    artist,
    sourcePath: audio.path,
    stems: [{ name: 'mix', buffer: audio.buffer }],
  });
}
