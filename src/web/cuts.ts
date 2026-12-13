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

/** A big change inside one shot (people walk in, the camera swings round) is measured against the last still taken. */
export const WEAKEST_CHANGE = 0.07;
export const DEFAULT_CHANGE = 0.12;
/** Stills inside one shot are at least this far apart, in seconds. */
const APART = 0.75;
/** A change is over when the picture has not moved further for this long, or has been changing for the longest wait. */
const SETTLED = 0.4, LONGEST_WAIT = 2;

export type Kind = 'cut' | 'change';
export interface Found { t: number; score: number; kind: Kind }

/**
 * Fed one picture after another, reports cuts a few pictures late (it needs to see what follows).
 * A cut is one sudden change standing alone. Fast movement changes every picture a little, and a muzzle flash
 * changes two in a row (on, then off), so neither stands alone.
 * Between cuts it also reports when the picture has drifted a long way from the last still: the same shot, but a new sight.
 */
export class CutFinder {
  private last: Uint8Array | null = null;
  private recent: { t: number; score: number }[] = [];
  private lastT = 0;
  /** The picture the last still was taken from, and when. */
  private still: Uint8Array | null = null;
  private stillT = 0;
  /** A change under way: when it began, and the furthest the picture has got from the last still. */
  private rising: { since: number; peak: number; peakT: number } | null = null;
  /** How many different pictures have been seen. */
  seen = 0;

  push(picture: Uint8Array, t: number): Found | null {
    const score = this.last ? difference(this.last, picture) : 0;
    // Exactly the same picture again, straight away, means we looked twice before the screen changed.
    if (this.last && score === 0 && t - this.lastT < 0.03) return null;
    this.lastT = t;
    this.last = picture;
    this.seen++;
    if (!this.still) { this.still = picture; this.stillT = t; }
    this.recent.push({ t, score });
    if (this.recent.length > LOOK * 2 + 1) this.recent.shift();

    if (this.recent.length === LOOK * 2 + 1) {
      const mid = this.recent[LOOK];
      let next = 0;
      for (let i = 0; i < this.recent.length; i++) if (i !== LOOK) next = Math.max(next, this.recent[i].score);
      if (mid.score >= WEAKEST && mid.score >= next * 2) {
        // A new shot: its first still is taken now, so later changes are measured from here.
        this.still = picture; this.stillT = mid.t; this.rising = null;
        return { t: mid.t, score: mid.score, kind: 'cut' };
      }
    }
    if (t - this.stillT < APART) return null;
    const drift = difference(this.still, picture);
    if (drift < WEAKEST_CHANGE) { this.rising = null; return null; }
    // The picture is on its way somewhere new. Wait until it has stopped changing, so the still shows where it ended up.
    if (!this.rising) this.rising = { since: t, peak: drift, peakT: t };
    else if (drift > this.rising.peak * 1.03) { this.rising.peak = drift; this.rising.peakT = t; }
    if (t - this.rising.peakT >= SETTLED || t - this.rising.since >= LONGEST_WAIT) {
      const score = this.rising.peak;
      this.rising = null; this.still = picture; this.stillT = t;
      return { t, score, kind: 'change' };
    }
    return null;
  }
}

export interface Cut { t: number; score: number; thumb: string; kind?: Kind; /** Set by hand, so the sliders leave it alone. */ pinned?: boolean; /** What happens from here, in a few plain words. */ text?: string }
export interface Breakdown {
  sceneId: string; videoId: string; duration: number;
  /** The opening picture, for the first shot. */
  first: string;
  /** What happens in the opening picture, in a few plain words. */
  firstText?: string;
  cuts: Cut[];
  /** How the camera moved, looked at a few times a second, flattened to [t, x, y, z, t, x, y, z, …]. See MoveSample. */
  motion?: number[];
  threshold: number;
  changeThreshold?: number;
  /** Where the film's picture was within the player, when black bars were trimmed off the stills. */
  frame?: Frame | null;
  /** False when the run was stopped before the end. */
  complete: boolean;
  madeAt: number;
}
/** One still within a shot. The first is where the shot starts; any others are big changes inside it. */
export interface Beat { start: number; end: number; thumb: string; cut: Cut | null; text: string }
export interface Shot { n: number; start: number; end: number; length: number; thumb: string; cut: Cut | null; beats: Beat[] }

/** The shots between the cuts that are at least as strong as the threshold, each with the stills taken inside it. */
export function shotsOf(b: Pick<Breakdown, 'duration' | 'first' | 'cuts' | 'firstText'>, threshold: number, changeThreshold = DEFAULT_CHANGE): Shot[] {
  const inside = (c: Cut) => c.t > 0 && c.t < b.duration;
  const isCut = (c: Cut) => (c.kind ?? 'cut') === 'cut';
  const all = b.cuts.filter(inside).sort((x, y) => x.t - y.t);
  const cuts = all.filter((c) => isCut(c) && (c.pinned || c.score >= threshold));
  const changes = all.filter((c) => !isCut(c) && (c.pinned || c.score >= changeThreshold));
  const starts: { t: number; thumb: string; cut: Cut | null }[] = [{ t: 0, thumb: b.first, cut: null }, ...cuts.map((c) => ({ t: c.t, thumb: c.thumb, cut: c }))];
  return starts.map((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].t : b.duration;
    const marks = [s, ...changes.filter((c) => c.t > s.t && c.t < end).map((c) => ({ t: c.t, thumb: c.thumb, cut: c as Cut | null }))];
    const beats = marks.map((m, j) => ({ start: m.t, end: j + 1 < marks.length ? marks[j + 1].t : end, thumb: m.thumb, cut: m.cut, text: (m.cut ? m.cut.text : b.firstText) ?? '' }));
    return { n: i + 1, start: s.t, end, length: end - s.t, thumb: s.thumb, cut: s.cut, beats };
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

/**
 * How fast the cutting is at each moment, in cuts a minute, as points along the scene for a graph.
 * Each cut counts most at its own moment and fades to nothing a few seconds either side, so a burst of quick
 * cuts makes a peak and a long shot makes a valley.
 */
export function paceCurve(shots: Shot[], duration: number, points = 160, reach = 6): { t: number; perMinute: number }[] {
  if (duration <= 0) return [];
  const cuts = shots.slice(1).map((s) => s.start);
  const out = [];
  for (let i = 0; i <= points; i++) {
    const t = (duration * i) / points;
    let weight = 0;
    for (const c of cuts) weight += Math.max(0, 1 - Math.abs(t - c) / reach);
    // Near the ends there is less scene to look at, so the same cutting would otherwise read as slower.
    const a = Math.min(reach, t), b = Math.min(reach, duration - t);
    const seen = a - (a * a) / (2 * reach) + b - (b * b) / (2 * reach);
    out.push({ t, perMinute: seen > 0 ? (weight / seen) * 60 : 0 });
  }
  return out;
}

/** How many shots there are of each length, shortest band first. */
export const BANDS: { label: string; under: number }[] = [
  { label: 'Under 1 s', under: 1 }, { label: '1 to 2 s', under: 2 }, { label: '2 to 4 s', under: 4 }, { label: '4 to 8 s', under: 8 }, { label: '8 s and over', under: Infinity },
];
export function lengthBands(shots: Shot[]): { label: string; count: number; seconds: number }[] {
  const out = BANDS.map((b) => ({ label: b.label, count: 0, seconds: 0 }));
  for (const s of shots) { const i = BANDS.findIndex((b) => s.length < b.under); out[i].count++; out[i].seconds += s.length; }
  return out;
}

/** Where the film's own picture sits inside the player, as fractions of the player's width and height. */
export interface Frame { x: number; y: number; w: number; h: number }
export const FRAME_W = 320, FRAME_H = 180;
/** Black is rarely quite black once a video has been squeezed. */
const DARK = 24;

/**
 * Works out where the black bars are, so stills can be trimmed to the film itself. Looked at through the whole run:
 * a bar is a row or column that is nearly always black. The player's own title or a suggested-video card
 * may sit on a bar for a few seconds, which is why "nearly always" and not "always".
 */
export class FrameFinder {
  private rows = new Uint32Array(FRAME_H);
  private cols = new Uint32Array(FRAME_W);
  private looks = 0;

  /** One look at the player, as the RGBA pixels of a FRAME_W by FRAME_H copy. */
  add(rgba: Uint8ClampedArray) {
    this.looks++;
    const rowLit = new Uint8Array(FRAME_H), colLit = new Uint8Array(FRAME_W);
    // Corners are left out of each test: that is where watermarks and player buttons live.
    const x0 = Math.round(FRAME_W * 0.1), x1 = FRAME_W - x0, y0 = Math.round(FRAME_H * 0.1), y1 = FRAME_H - y0;
    for (let y = 0; y < FRAME_H; y++) {
      for (let x = 0; x < FRAME_W; x++) {
        const i = (y * FRAME_W + x) * 4;
        if ((rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8 <= DARK) continue;
        if (x >= x0 && x < x1) rowLit[y] = 1;
        if (y >= y0 && y < y1) colLit[x] = 1;
      }
    }
    for (let y = 0; y < FRAME_H; y++) this.rows[y] += rowLit[y];
    for (let x = 0; x < FRAME_W; x++) this.cols[x] += colLit[x];
  }

  /** The film's picture, or null when there are no bars to trim or too little has been seen to be sure. */
  frame(): Frame | null {
    if (this.looks < 12) return null;
    const need = this.looks * 0.15;
    const span = (lit: Uint32Array): [number, number] => {
      let a = 0, b = lit.length - 1;
      while (a < b && lit[a] < need) a++;
      while (b > a && lit[b] < need) b--;
      // The edge of a bar is soft, so step one line into the picture wherever there is a bar.
      return [a > 0 ? a + 1 : 0, b < lit.length - 1 ? b : lit.length];
    };
    const [top, bottom] = span(this.rows), [left, right] = span(this.cols);
    const f = { x: left / FRAME_W, y: top / FRAME_H, w: (right - left) / FRAME_W, h: (bottom - top) / FRAME_H };
    // A very dark scene can look like one big bar. Do not trim to a sliver.
    if (f.w < 0.4 || f.h < 0.3) return null;
    return f.w > 0.985 && f.h > 0.985 ? null : f;
  }
}

/** A still cut down to the film's picture and saved small. */
export async function trimStill(dataUrl: string, frame: Frame | null, width = 480): Promise<string> {
  if (!dataUrl) return dataUrl;
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const f = frame ?? { x: 0, y: 0, w: 1, h: 1 };
  const sw = f.w * img.naturalWidth, sh = f.h * img.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(Math.min(width, sw)); canvas.height = Math.round((canvas.width * sh) / sw);
  canvas.getContext('2d')!.drawImage(img, f.x * img.naturalWidth, f.y * img.naturalHeight, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.72);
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

/** One picture on a comic page: a still of a shot, either its opening or a change worth showing. */
export interface Panel { shot: Shot; beat: Beat; opening: boolean }
/** A comic page: its panels in order, already dealt into rows. */
export interface ComicPage { n: number; rows: Panel[][] }

/** How a page of so many panels is dealt into rows. Every other page uses the mirror, so pages do not all look alike. */
const ROWS: Record<number, number[]> = { 1: [1], 2: [1, 1], 3: [1, 2], 4: [1, 2, 1], 5: [2, 1, 2], 6: [1, 3, 2], 7: [2, 3, 2], 8: [3, 2, 3] };
/** Stills of one shot closer together than this are not both shown. */
const PANELS_APART = 3;

/**
 * The stills worth a panel: every shot's opening, and from a long shot the one or two biggest changes inside it,
 * so a shot where little happens is one picture and not five.
 */
export function panelsOf(shots: Shot[]): Panel[][] {
  return shots.map((shot) => {
    const room = shot.length >= 15 ? 2 : shot.length >= 6 ? 1 : 0;
    const strength = (b: Beat) => (b.cut?.pinned ? 1 : b.cut?.score ?? 0);
    const kept: Beat[] = [];
    for (const b of shot.beats.slice(1).sort((x, y) => strength(y) - strength(x))) {
      if (kept.length >= room) break;
      if ([shot.beats[0], ...kept].every((k) => Math.abs(k.start - b.start) >= PANELS_APART)) kept.push(b);
    }
    return [{ shot, beat: shot.beats[0], opening: true }, ...kept.sort((x, y) => x.start - y.start).map((beat) => ({ shot, beat, opening: false }))];
  });
}

/** The scene as comic pages of up to `most` panels. A shot's panels stay on one page. */
export function pagesOf(shots: Shot[], most = 8): ComicPage[] {
  const pages: Panel[][] = [[]];
  for (const group of panelsOf(shots)) {
    if (pages[pages.length - 1].length && pages[pages.length - 1].length + group.length > most) pages.push([]);
    pages[pages.length - 1].push(...group);
  }
  // A last page with a single panel looks orphaned: it borrows a shot from the page before.
  const last = pages[pages.length - 1], before = pages[pages.length - 2];
  if (before && last.length === 1) {
    const from = before.map((p) => p.opening).lastIndexOf(true);
    if (from > 2) last.unshift(...before.splice(from));
  }
  return pages.filter((p) => p.length).map((panels, i) => {
    const pattern = ROWS[Math.min(panels.length, 8)] ?? [panels.length];
    const dealt = i % 2 ? [...pattern].reverse() : pattern;
    let at = 0;
    return { n: i + 1, rows: dealt.map((count) => panels.slice(at, (at += count))) };
  });
}

// ---- How the camera moves ----
// Measured, not guessed: while the scene plays, the middle of the picture is compared with itself a moment
// earlier to see how far everything slid, and whether it grew or shrank. A subject that fills the frame and
// moves can look like a camera move, so each answer is a good first reading, not the last word.

export const MOVE_W = 160, MOVE_H = 90;
/** Looks are at least this far apart, in seconds, so slow moves add up to something that can be seen. */
const MOVE_GAP = 0.1;

/** How far `now` has slid along from `then`, in places, or null when the two do not match up anywhere. */
function slide(then: Float32Array, now: Float32Array, from: number, to: number, reach: number): number | null {
  let lo = Infinity, hi = -Infinity;
  for (let i = from; i < to; i++) { lo = Math.min(lo, now[i]); hi = Math.max(hi, now[i]); }
  // Nothing to hold on to (a black or flat picture): call it no movement.
  if (hi - lo < 6) return 0;
  const cost = (s: number) => {
    let sum = 0, n = 0;
    for (let i = Math.max(from, from - s); i < Math.min(to, to - s); i++) { sum += Math.abs(now[i] - then[i + s]); n++; }
    return sum / n;
  };
  let best = 0, least = Infinity;
  const costs: number[] = [];
  for (let s = -reach; s <= reach; s++) { const c = cost(s); costs.push(c); if (c < least) { least = c; best = s; } }
  // No good match (a cut, a flash), or the picture went further than we look.
  if (least > Math.max(4, (hi - lo) * 0.12) || Math.abs(best) === reach) return null;
  const a = costs[best + reach - 1], b = least, c = costs[best + reach + 1];
  const curve = a - 2 * b + c;
  return best + (curve > 1e-6 ? (0.5 * (a - c)) / curve : 0);
}

/** One look at the movement: when, how far the camera turned right and up (in picture widths and heights), and how much it pushed in. */
export type MoveSample = [t: number, x: number, y: number, z: number];

export class MoveFinder {
  private then: { t: number; cols: Float32Array; rows: Float32Array } | null = null;
  readonly samples: MoveSample[] = [];

  /** `grey` is MOVE_W × MOVE_H, from the middle of the picture. */
  push(grey: Uint8Array, t: number) {
    const last = this.then;
    if (last && t - last.t < MOVE_GAP && t >= last.t) return;
    const cols = new Float32Array(MOVE_W), rows = new Float32Array(MOVE_H);
    for (let y = 0; y < MOVE_H; y++) for (let x = 0; x < MOVE_W; x++) { const v = grey[y * MOVE_W + x]; cols[x] += v / MOVE_H; rows[y] += v / MOVE_W; }
    this.then = { t, cols, rows };
    // After a pause or a jump there is nothing sensible to compare with.
    if (!last || t < last.t || t - last.t > 0.6) return;
    const half = MOVE_W / 2;
    const across = slide(last.cols, cols, 0, MOVE_W, 24), down = slide(last.rows, rows, 0, MOVE_H, 14);
    if (across == null || down == null) return;
    const left = slide(last.cols, cols, 0, half, 12), right = slide(last.cols, cols, half, MOVE_W, 12);
    // Pushing in, the left half slides left and the right half slides right.
    const z = left == null || right == null ? 0 : (left - right) / half;
    // The picture sliding left means the camera turned right; sliding down means it tilted up.
    const round = (v: number) => Math.round(v * 1e4) / 1e4;
    this.samples.push([Math.round(((t + last.t) / 2) * 100) / 100, round(across / MOVE_W), round(-down / MOVE_H), round(z)]);
  }
}

/** What the camera does through a stretch of the scene. */
export interface Move { pan: -1 | 0 | 1; tilt: -1 | 0 | 1; push: -1 | 0 | 1; handheld: boolean; still: boolean; /** "Pan right, push in" */ label: string; /** "→" */ sign: string }

const ARROWS = ['↙', '↓', '↘', '←', '', '→', '↖', '↑', '↗'];

/** Reads the camera move between two moments from the looks taken there, or null when there are too few. */
export function moveOf(samples: MoveSample[] | undefined, start: number, end: number): Move | null {
  // The edges are left out: the looks either side of a cut are the least sure.
  const inside = (samples ?? []).filter((s) => s[0] > start + 0.12 && s[0] < end - 0.12);
  if (inside.length < 2) return null;
  let x = 0, y = 0, z = 0, ax = 0, ay = 0, az = 0;
  for (const s of inside) { x += s[1]; y += s[2]; z += s[3]; ax += Math.abs(s[1]); ay += Math.abs(s[2]); az += Math.abs(s[3]); }
  const seconds = Math.max(0.3, inside[inside.length - 1][0] - inside[0][0]);
  // A move goes somewhere: most of the sliding is in one direction, and it adds up to a good part of the picture.
  const going = (net: number, all: number, least: number) => (Math.abs(net) >= least && Math.abs(net) >= all * 0.6 ? (Math.sign(net) as -1 | 1) : 0);
  const pan = going(x, ax, 0.12), tilt = going(y, ay, 0.12), push = going(z, az, 0.1);
  // What is left over once the going-somewhere is taken out is wobble.
  const wobble = (ax - Math.abs(x) + (ay - Math.abs(y))) / seconds;
  const handheld = wobble >= 0.04;
  const still = !pan && !tilt && !push && (ax + ay) / seconds < 0.012;
  const parts = [pan && `Pan ${pan > 0 ? 'right' : 'left'}`, tilt && `Tilt ${tilt > 0 ? 'up' : 'down'}`, push && (push > 0 ? 'Push in' : 'Pull out'), handheld && 'Handheld', still && 'Still'].filter(Boolean) as string[];
  const label = parts.map((p, i) => (i ? p.toLowerCase() : p)).join(', ');
  const sign = [ARROWS[(tilt + 1) * 3 + pan + 1], push > 0 ? '⊕' : push < 0 ? '⊖' : '', handheld ? '≈' : ''].join('');
  return { pan, tilt, push, handheld, still, label, sign };
}
