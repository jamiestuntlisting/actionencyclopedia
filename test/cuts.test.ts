import { describe, expect, it } from 'vitest';
import { Clock, MOVE_H, MOVE_W, MoveFinder, moveOf, CutFinder, FRAME_H, FRAME_W, FrameFinder, lengthBands, paceCurve, DEFAULT_THRESHOLD, SIG_H, SIG_W, difference, paceOf, pagesOf, panelsOf, type Shot, shotsOf } from '../src/web/cuts';

/** A small grey picture: a bright bar on a flat background, with a little grain. */
function picture(background: number, bar: number, seed = 0): Uint8Array {
  const p = new Uint8Array(SIG_W * SIG_H);
  for (let i = 0; i < p.length; i++) {
    const x = i % SIG_W;
    p[i] = Math.max(0, Math.min(255, (x >= bar && x < bar + 6 ? 220 : background) + ((i * 7 + seed * 13) % 5) - 2));
  }
  return p;
}

describe('finding cuts', () => {
  it('scores a new picture far above movement within a shot', () => {
    expect(difference(picture(40, 5), picture(40, 5, 1))).toBeLessThan(0.02);
    expect(difference(picture(40, 5), picture(40, 7))).toBeLessThan(difference(picture(40, 5), picture(150, 20)) / 2);
    expect(difference(picture(40, 5), picture(150, 20))).toBeGreaterThan(DEFAULT_THRESHOLD);
  });

  it('reports each hard cut once, at its own time, and ignores movement and flashes', () => {
    const finder = new CutFinder();
    const found: number[] = [];
    for (let f = 0; f < 150; f++) {
      const t = f / 30;
      // Shots change at 1.5 s and 3 s. The bar drifts all the time. One white flash frame at 2 s.
      const shot = t < 1.5 ? 40 : t < 3 ? 150 : 90;
      const frame = f === 60 ? picture(250, 0) : picture(shot, Math.abs(((f >> 1) % 40) - 20), f);
      const hit = finder.push(frame, t);
      if (hit && hit.kind === 'cut' && hit.score >= DEFAULT_THRESHOLD) found.push(Number(hit.t.toFixed(2)));
    }
    expect(found).toEqual([1.5, 3]);
  });

  it('finds both cuts around a short shot that does not move', () => {
    const finder = new CutFinder();
    const found: number[] = [];
    // Looked at 60 times a second, as the page does: a still card from 1 s to 1.5 s between two moving shots.
    for (let f = 0; f < 180; f++) {
      const t = f / 60;
      const hit = finder.push(t < 1 ? picture(40, f % 20 < 10 ? 4 : 5, f) : t < 1.5 ? picture(200, 3) : picture(90, f % 20 < 10 ? 14 : 15, f), t);
      if (hit && hit.kind === 'cut' && hit.score >= DEFAULT_THRESHOLD) found.push(Number(hit.t.toFixed(2)));
    }
    expect(found).toEqual([1, 1.5]);
  });

  it('takes a second still when the picture changes a lot within one shot, and keeps it in that shot', () => {
    const finder = new CutFinder();
    const found: string[] = [];
    // One cut at 1 s. Then the same shot slowly fills with light from 2 s to 3 s: no single picture jumps.
    for (let f = 0; f < 150; f++) {
      const t = f / 30;
      const light = t < 2 ? 60 : Math.min(200, 60 + (t - 2) * 140);
      const hit = finder.push(t < 1 ? picture(200, 3 + (f % 2), f) : picture(light, 10 + (f % 2), f), t);
      if (hit) found.push(`${hit.kind} ${hit.t.toFixed(1)}`);
    }
    expect(found[0]).toBe('cut 1.0');
    expect(found.slice(1).every((x) => x.startsWith('change'))).toBe(true);
    expect(found.length).toBeGreaterThan(1);
    expect(Number(found[1].split(' ')[1])).toBeGreaterThanOrEqual(2);

    const b = { duration: 10, first: 'a', cuts: [{ t: 4, score: 0.3, thumb: 'c' }, { t: 2, score: 0.2, thumb: 'b', kind: 'change' as const }, { t: 6, score: 0.08, thumb: 'x', kind: 'change' as const }] };
    const shots = shotsOf(b, 0.1, 0.12);
    expect(shots.map((s) => [s.length, s.beats.map((x) => x.thumb).join('')])).toEqual([[4, 'ab'], [6, 'c']]);
    expect(shots[0].beats.map((x) => [x.start, x.end])).toEqual([[0, 2], [2, 4]]);
    // A lower setting lets the weaker change in, and one set by hand always counts.
    expect(shotsOf(b, 0.1, 0.07)[1].beats).toHaveLength(2);
    expect(shotsOf({ ...b, cuts: [{ t: 6, score: 0.01, thumb: 'x', kind: 'cut' as const, pinned: true }] }, 0.1)).toHaveLength(2);
  });

  it('turns cuts into shots with lengths, and the threshold decides which cuts count', () => {
    const b = { duration: 10, first: 'a', cuts: [{ t: 4.5, score: 0.3, thumb: 'c' }, { t: 1.5, score: 0.3, thumb: 'b' }, { t: 6, score: 0.06, thumb: 'x' }] };
    expect(shotsOf(b, 0.1).map((s) => [s.n, s.start, s.length, s.thumb])).toEqual([[1, 0, 1.5, 'a'], [2, 1.5, 3, 'b'], [3, 4.5, 5.5, 'c']]);
    expect(shotsOf(b, 0.05)).toHaveLength(4);
    const pace = paceOf(shotsOf(b, 0.1))!;
    expect(pace.shots).toBe(3);
    expect(pace.average).toBeCloseTo(10 / 3);
    expect(pace.median).toBe(3);
    expect(pace.perMinute).toBe(12);
    expect(paceOf([])).toBeNull();
  });

  it('fills in the time between the player’s reports, but only while playing', () => {
    const c = new Clock();
    c.hear(10, 1000); c.hear(10, 1100);
    expect(c.read(1000, true)).toBe(10);
    expect(c.read(1200, true)).toBeCloseTo(10.2);
    expect(c.read(1200, false)).toBe(10);
    expect(c.read(8000, true)).toBe(10);
    expect(c.read(9000, true)).toBe(10.5);
    // Starting to play again does not jump ahead by the time spent paused.
    expect(c.read(9500, false)).toBe(10);
    expect(c.read(9600, true)).toBe(10);
  });

  it('finds the black bars round a film, even when the player draws on them for a while', () => {
    /** A player picture: the film fills the middle, with bars of the given sizes (in lines) round it. */
    const look = (top: number, side: number, film: number, titleOnBar = false) => {
      const p = new Uint8ClampedArray(FRAME_W * FRAME_H * 4);
      for (let y = 0; y < FRAME_H; y++) for (let x = 0; x < FRAME_W; x++) {
        const inFilm = y >= top && y < FRAME_H - top && x >= side && x < FRAME_W - side;
        const v = inFilm ? film : titleOnBar && y < 12 && x < 200 ? 240 : 8;
        p.set([v, v, v, 255], (y * FRAME_W + x) * 4);
      }
      return p;
    };
    const wide = new FrameFinder();
    // A letterboxed film: 20 lines of bar top and bottom. The player's title sits on the top bar for 3 looks in 40,
    // and the film itself goes black for a few.
    for (let i = 0; i < 40; i++) wide.add(look(20, 0, i % 9 === 0 ? 5 : 120, i < 3));
    const f = wide.frame()!;
    expect(f.x).toBe(0);
    expect(f.w).toBe(1);
    expect(f.y).toBeCloseTo(21 / FRAME_H);
    expect(f.h).toBeCloseTo((FRAME_H - 21 - 21) / FRAME_H);

    const old = new FrameFinder();
    for (let i = 0; i < 40; i++) old.add(look(0, 40, 120));
    expect(old.frame()).toMatchObject({ y: 0, h: 1 });
    expect(old.frame()!.x).toBeCloseTo(41 / FRAME_W);

    const full = new FrameFinder();
    for (let i = 0; i < 40; i++) full.add(look(0, 0, 120));
    expect(full.frame()).toBeNull();
    const dark = new FrameFinder();
    for (let i = 0; i < 40; i++) dark.add(look(0, 0, 5));
    expect(dark.frame()).toBeNull();
    const brief = new FrameFinder();
    for (let i = 0; i < 5; i++) brief.add(look(20, 0, 120));
    expect(brief.frame()).toBeNull();
  });

  it('graphs the pace: quick cutting makes a peak, a long shot a valley, and steady cutting a flat line', () => {
    const steady = { duration: 60, first: '', cuts: Array.from({ length: 29 }, (_, i) => ({ t: (i + 1) * 2, score: 1, thumb: '' })) };
    const flat = paceCurve(shotsOf(steady, 0.1), 60);
    // A cut every 2 seconds is 30 a minute, all the way along.
    for (const p of flat.filter((x) => x.t > 6 && x.t < 54)) expect(p.perMinute).toBeGreaterThan(26), expect(p.perMinute).toBeLessThan(34);

    // Ten quick cuts between 20 s and 25 s, nothing else.
    const burst = { duration: 60, first: '', cuts: Array.from({ length: 10 }, (_, i) => ({ t: 20 + i * 0.5, score: 1, thumb: '' })) };
    const curve = paceCurve(shotsOf(burst, 0.1), 60);
    const at = (t: number) => curve.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)).perMinute;
    expect(at(22)).toBeGreaterThan(60);
    expect(at(45)).toBe(0);
    expect(at(22)).toBeGreaterThan(at(17));

    expect(lengthBands(shotsOf(burst, 0.1)).map((b) => b.count)).toEqual([9, 0, 0, 0, 2]);
    expect(paceCurve([], 0)).toEqual([]);
  });

  it('carries a few plain words for each still', () => {
    const b = { duration: 10, first: 'a', firstText: 'Bridge at night', cuts: [{ t: 4, score: 0.3, thumb: 'c', text: 'Man rides motorcycle' }, { t: 2, score: 0.2, thumb: 'b', kind: 'change' as const }] };
    expect(shotsOf(b, 0.1).flatMap((s) => s.beats.map((x) => x.text))).toEqual(['Bridge at night', '', 'Man rides motorcycle']);
  });
});

describe('comic pages', () => {
  const shot = (n: number, start: number, length: number, changes: [number, number][] = []): Shot => {
    const times = [start, ...changes.map(([t]) => t), start + length];
    const beats = [null, ...changes].map((c, i) => ({ start: times[i], end: times[i + 1], thumb: '', text: '', cut: c ? { t: c[0], score: c[1], thumb: '', kind: 'change' as const } : null }));
    return { n, start, end: start + length, length, thumb: '', cut: null, beats };
  };

  it('shows a quiet long shot as a few pictures, not every still', () => {
    // Eighteen seconds with five changes: the opening and the two strongest that are far enough apart.
    const long = shot(1, 0, 18, [[1.2, 0.2], [3.3, 0.5], [8.9, 0.3], [11.1, 0.9], [16.9, 0.4]]);
    const short = shot(2, 18, 2, [[19, 0.9]]);
    const mid = shot(3, 20, 7, [[21, 0.9], [25, 0.3]]);
    expect(panelsOf([long, short, mid]).map((g) => g.map((p) => p.beat.start))).toEqual([[0, 3.3, 11.1], [18], [20, 25]]);
  });

  it('deals the panels onto pages of at most eight, keeping a shot together', () => {
    const shots = Array.from({ length: 11 }, (_, i) => shot(i + 1, i * 10, 10, [[i * 10 + 5, 0.5]]));
    const pages = pagesOf(shots);
    expect(pages.map((p) => p.rows.map((r) => r.length))).toEqual([[3, 2, 3], [3, 2, 3], [1, 3, 2]]);
    expect(pages.flatMap((p) => p.rows.flat()).map((p) => p.beat.start)).toEqual(shots.flatMap((s) => [s.start, s.start + 5]));
    // A lone last panel takes a shot from the page before.
    const nine = pagesOf(Array.from({ length: 9 }, (_, i) => shot(i + 1, i, 1)));
    expect(nine.map((p) => p.rows.flat().length)).toEqual([7, 2]);
  });
});

describe('camera moves', () => {
  // A busy picture much bigger than the frame, so the frame can travel over it.
  const BIG = 600;
  const world = new Uint8Array(BIG * BIG);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const blobs = Array.from({ length: 220 }, () => [rnd() * BIG, rnd() * BIG, 6 + rnd() * 22, 60 + rnd() * 190]);
  for (let y = 0; y < BIG; y++) for (let x = 0; x < BIG; x++) {
    let v = 30;
    for (const [bx, by, r, l] of blobs) if ((x - bx) ** 2 + (y - by) ** 2 < r * r) v = l;
    world[y * BIG + x] = v;
  }
  /** The frame looking at the world with its middle at (cx, cy), `scale` world pixels to one of its own. */
  const frame = (cx: number, cy: number, scale = 1) => {
    const out = new Uint8Array(MOVE_W * MOVE_H);
    for (let y = 0; y < MOVE_H; y++) for (let x = 0; x < MOVE_W; x++) {
      const wx = Math.round(cx + (x - MOVE_W / 2) * scale), wy = Math.round(cy + (y - MOVE_H / 2) * scale);
      out[y * MOVE_W + x] = world[Math.max(0, Math.min(BIG - 1, wy)) * BIG + Math.max(0, Math.min(BIG - 1, wx))];
    }
    return out;
  };
  /** Three seconds of looking, with the camera where `at` says at each moment. */
  const watch = (at: (t: number) => [number, number, number?]) => {
    const finder = new MoveFinder();
    for (let i = 0; i <= 72; i++) { const t = i / 24; finder.push(frame(...at(t)), t); }
    return moveOf(finder.samples, 0, 3)!;
  };

  it('tells a pan from a tilt, and which way', () => {
    expect(watch((t) => [200 + t * 60, 300])).toMatchObject({ pan: 1, tilt: 0, label: 'Pan right', sign: '→' });
    expect(watch((t) => [400 - t * 60, 300])).toMatchObject({ pan: -1, label: 'Pan left', sign: '←' });
    expect(watch((t) => [300, 400 - t * 40])).toMatchObject({ pan: 0, tilt: 1, label: 'Tilt up', sign: '↑' });
    expect(watch((t) => [200 + t * 60, 200 + t * 40])).toMatchObject({ pan: 1, tilt: -1, label: 'Pan right, tilt down', sign: '↘' });
  });

  it('sees a push in, a still frame, and a hand-held wobble', () => {
    expect(watch((t) => [300, 300, 1.6 - t * 0.25])).toMatchObject({ pan: 0, tilt: 0, push: 1, label: 'Push in' });
    expect(watch((t) => [300, 300, 1 + t * 0.25])).toMatchObject({ push: -1, label: 'Pull out' });
    expect(watch(() => [300, 300])).toMatchObject({ still: true, handheld: false, label: 'Still', sign: '' });
    expect(watch((t) => [300 + Math.sin(t * 19) * 5 + Math.sin(t * 7) * 4, 300 + Math.cos(t * 13) * 4])).toMatchObject({ pan: 0, tilt: 0, handheld: true, label: 'Handheld' });
  });

  it('says nothing across a cut or with too little to go on', () => {
    const finder = new MoveFinder();
    finder.push(frame(100, 100), 0); finder.push(frame(450, 420), 0.2); finder.push(frame(120, 480), 0.4);
    expect(finder.samples).toEqual([]);
    expect(moveOf(finder.samples, 0, 1)).toBeNull();
    expect(moveOf(undefined, 0, 1)).toBeNull();
  });
});
