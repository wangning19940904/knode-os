import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Where a run's model work goes, carried along its async calls
 * (docs/design/27 §8).
 *
 * - `withRemote(remote, fn)`: a pack's work may be offered to remote workers
 *   (`remote` set) or must stay here (null: a private pack, or no `--remote`).
 *   `runAgent` reads it, since a system calls it with no word of its pack.
 * - `captureEither(fn)`: who answered the model calls made inside `fn`, for a
 *   caller that only gets text back (the judge's client), also when `fn` fails.
 */

export interface Placement {
  /** The remote worker that answered; absent = this machine. */
  worker?: string;
  /** The CLI and model it ran on, as records keep it: `codex-cli:<model>`. */
  backend: string;
  /** The pool of the worker that answered (docs/design/32 §2). */
  pool?: string;
}

const remoteScope = new AsyncLocalStorage<unknown>();
const captured = new AsyncLocalStorage<Placement[]>();

export function withRemote<R, T>(remote: R | null, fn: () => Promise<T>): Promise<T> {
  return remoteScope.run(remote, fn);
}

export function currentRemote<R>(): R | null {
  return (remoteScope.getStore() as R | undefined) ?? null;
}

export function notePlacement(p: Placement): void {
  captured.getStore()?.push(p);
}

/** The placements noted inside `fn`, with its value or the error it threw. */
export async function captureEither<T>(fn: () => Promise<T>): Promise<{ value?: T; error?: unknown; placements: Placement[] }> {
  const placements: Placement[] = [];
  try {
    const value = await captured.run(placements, fn);
    return { value, placements };
  } catch (error) {
    return { error, placements };
  }
}

/** The system and task a piece of work belongs to, carried along an answer or a build (a stuck piece names them). */
export interface PieceTag {
  system: string;
  task?: string;
}

const pieceTag = new AsyncLocalStorage<PieceTag>();

export function withPieceTag<T>(tag: PieceTag, fn: () => Promise<T>): Promise<T> {
  return pieceTag.run(tag, fn);
}

export function currentPieceTag(): PieceTag | null {
  return pieceTag.getStore() ?? null;
}

export interface CachedArchiveRef {
  sha256: string;
  bytes: number;
}

const archiveWave = new AsyncLocalStorage<Map<string, CachedArchiveRef>>();

export function withArchiveWave<T>(fn: () => Promise<T>): Promise<T> {
  return archiveWave.run(new Map(), fn);
}

export function currentArchiveWave(): Map<string, CachedArchiveRef> | null {
  return archiveWave.getStore() ?? null;
}
