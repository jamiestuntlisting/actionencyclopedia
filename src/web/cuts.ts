// Finding the cuts in a scene. The app watches the player on the person's own screen (the same tab sharing the
// screenshots use) and notes each moment the whole picture changes at once. No video is downloaded.
// This is a test: results are kept in this browser only.

/** Pictures are compared as small grey copies: big enough to tell shots apart, small enough to ignore grain. */
export const SIG_W = 32, SIG_H = 18;
const BINS = 16;

/** How different two small grey pictures are, from 0 (the same) to 1. Mixes where the light is with how much of it there is. */
export function difference(a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray): number {
  let moved = 0;
  const ha = new Float32Array(BINS), hb = new Float32Array(BINS);
  for (let i = 0; i < a.length; i++) {
    moved += Math.abs(a[i] - b[i]);
    ha[a[i] >> 4]++; hb[b[i] >> 4]++;
  }
  let tone = 0;
  for (let i = 0; i < BINS; i++) tone += Math.abs(ha[i] - hb[i]);
  return 0.6 * (moved / a.length / 255) + 0.4 * (tone / a.length / 2);
}

/** The grey copy of a picture's RGBA pixels. */
export function grey(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8;
  return out;
}

/** Anything weaker than this is never a cut. The slider on the page chooses a threshold above it afterwards. */
export const WEAKEST = 0.04;
export const DEFAULT_THRESHOLD = 0.1;
const LOOK = 3;

export interface Found { t: number; score: number }

/**
 * Fed one picture after another, reports cuts a few pictures late (it needs to see what follows).
 * A cut is one sudden change standing alone. Fast movement changes every picture a little, and a muzzle flash
 * changes two in a row (on, then off), so neither stands alone.
 */
export class CutFinder {
  private last: Uint8Array | null = null;
  private recent: Found[] = [];
  private lastT = 0;
  /** How many different pictures have been seen. */
  seen = 0;

  push(picture: Uint8Array, t: number): Found | null {
    const score = this.last ? difference(this.last, picture) : 0;
    // Exactly the same picture again, straight away, means we looked twice before the screen changed.
    if (this.last && score === 0 && t - this.lastT < 0.03) return null;
    this.lastT = t;
    this.last = picture;
    this.seen++;
    this.recent.push({ t, score });
    if (this.recent.length > LOOK * 2 + 1) this.recent.shift();
    if (this.recent.length < LOOK * 2 + 1) return null;
    const mid = this.recent[LOOK];
    if (mid.score < WEAKEST) return null;
    let next = 0;
    for (let i = 0; i < this.recent.length; i++) if (i !== LOOK) next = Math.max(next, this.recent[i].score);
    return mid.score >= next * 2 ? { t: mid.t, score: mid.score } : null;
  }
}

export interface Cut { t: number; score: number; thumb: string }
export interface Breakdown {
  sceneId: string; videoId: string; duration: number;
  /** The opening picture, for the first shot. */
  first: string;
  cuts: Cut[];
  threshold: number;
  /** False when the run was stopped before the end. */
  complete: boolean;
  madeAt: number;
}
export interface Shot { n: number; start: number; end: number; length: number; thumb: string; cut: Cut | null }

/** The shots between the cuts that are at least as strong as the threshold. */
export function shotsOf(b: Pick<Breakdown, 'duration' | 'first' | 'cuts'>, threshold: number): Shot[] {
  const cuts = b.cuts.filter((c) => c.score >= threshold && c.t > 0 && c.t < b.duration).sort((x, y) => x.t - y.t);
  const starts: { t: number; thumb: string; cut: Cut | null }[] = [{ t: 0, thumb: b.first, cut: null }, ...cuts.map((c) => ({ t: c.t, thumb: c.thumb, cut: c }))];
  return starts.map((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].t : b.duration;
    return { n: i + 1, start: s.t, end, length: end - s.t, thumb: s.thumb, cut: s.cut };
  });
}

export interface Pace { shots: number; average: number; median: number; shortest: number; longest: number; perMinute: number }
export function paceOf(shots: Shot[]): Pace | null {
  if (!shots.length) return null;
  const lens = shots.map((s) => s.length).sort((a, b) => a - b);
  const total = lens.reduce((a, b) => a + b, 0);
  const mid = lens.length >> 1;
  return {
    shots: shots.length, average: total / lens.length,
    median: lens.length % 2 ? lens[mid] : (lens[mid - 1] + lens[mid]) / 2,
    shortest: lens[0], longest: lens[lens.length - 1],
    perMinute: total > 0 ? ((shots.length - 1) / total) * 60 : 0,
  };
}

/** The player only says where it is a few times a second. This fills in the moments between. */
export class Clock {
  private said = -1; private at = 0; private was = false;
  hear(seconds: number, nowMs: number) { if (seconds !== this.said) { this.said = seconds; this.at = nowMs; } }
  read(nowMs: number, playing: boolean): number {
    if (this.said < 0) return 0;
    // Time only starts to pass from the moment playback starts.
    if (playing && !this.was) this.at = nowMs;
    this.was = playing;
    return playing ? this.said + Math.min(0.5, (nowMs - this.at) / 1000) : this.said;
  }
}

// Kept in this browser (IndexedDB), one breakdown per scene.
function store(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('action-encyclopedia-cuts', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('breakdowns', { keyPath: 'sceneId' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await store();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = work(db.transaction('breakdowns', mode).objectStore('breakdowns'));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    });
  } finally { db.close(); }
}
export const loadBreakdown = (sceneId: string) => run<Breakdown | undefined>('readonly', (s) => s.get(sceneId)).catch(() => undefined);
export const saveBreakdown = (b: Breakdown) => run<unknown>('readwrite', (s) => s.put(b)).catch(() => undefined);
export const deleteBreakdown = (sceneId: string) => run<unknown>('readwrite', (s) => s.delete(sceneId)).catch(() => undefined);
