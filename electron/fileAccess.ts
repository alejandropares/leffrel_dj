import path from 'node:path';

/**
 * The renderer can only read files the user explicitly handed over (open
 * dialog, drag and drop) and write to locations the user picked (save
 * dialog, chosen folders), plus the app's own workspace. This keeps a
 * compromised renderer from reading arbitrary files from disk.
 */
export class FileAccessPolicy {
  private readonly readable = new Set<string>();
  private readonly writableFiles = new Set<string>();
  private readonly writableDirs = new Set<string>();

  constructor(private readonly workspaceDir: string) {}

  private normalize(p: string): string {
    return path.resolve(p);
  }

  private isInside(dir: string, target: string): boolean {
    const relative = path.relative(dir, target);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  }

  allowRead(p: string): void {
    this.readable.add(this.normalize(p));
  }

  allowWriteFile(p: string): void {
    const normalized = this.normalize(p);
    this.writableFiles.add(normalized);
    this.readable.add(normalized);
  }

  allowWriteDir(dir: string): void {
    this.writableDirs.add(this.normalize(dir));
  }

  canRead(p: string): boolean {
    const target = this.normalize(p);
    if (this.readable.has(target)) return true;
    if (this.isInside(this.workspaceDir, target)) return true;
    for (const dir of this.writableDirs) if (this.isInside(dir, target)) return true;
    return false;
  }

  canWrite(p: string): boolean {
    const target = this.normalize(p);
    if (this.writableFiles.has(target)) return true;
    if (this.isInside(this.workspaceDir, target)) return true;
    for (const dir of this.writableDirs) if (this.isInside(dir, target)) return true;
    return false;
  }
}

/** Rejects names that would escape the target folder. */
export function safeFileName(name: string): string {
  const base = path.basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim();
  if (!base || base === '.' || base === '..') throw new Error(`Invalid file name: ${name}`);
  return base;
}
