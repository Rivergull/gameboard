import { describe, expect, it } from 'vitest';
import { route } from '../src/canvas/route.ts';
import { snapMove } from '../src/canvas/snap.ts';

const r = (x: number, y: number, w = 100, h = 50) => ({ x, y, w, h });

describe('snapping', () => {
  it('pulls edges and centres into line and draws the guide across both cards', () => {
    const s = snapMove(r(4, 200), [r(0, 0)], 6);
    expect([s.dx, s.dy]).toEqual([-4, 0]);
    expect(s.guides).toContainEqual({ axis: 'x', at: 0, from: 0, to: 250 });
  });
  it('leaves distant cards alone', () => expect(snapMove(r(40, 200), [r(0, 0, 10, 10)], 6)).toEqual({ dx: 0, dy: 0, guides: [] }));
  it('matches the existing gap at the end of a row', () => {
    const s = snapMove(r(263, 3), [r(0, 0), r(130, 0)], 6);
    expect([s.dx, s.dy]).toEqual([-3, -3]);
    expect(s.guides.filter((g) => g.gap)).toHaveLength(2);
  });
  it('centres a card between two neighbours', () => {
    const s = snapMove(r(147, 7), [r(0, 0), r(300, 0)], 6);
    expect(s.dx).toBe(3);
  });
});

describe('routing', () => {
  it('straight links stop at the card edge', () => {
    const a = route({ rect: r(0, 0) }, { rect: r(300, 0) }, 'straight');
    expect([a.start.x, a.end.x]).toEqual([106, 294]);
  });
  it('elbows only ever turn at right angles', () => {
    for (const [x, y] of [[300, 0], [300, 200], [-300, 200], [0, 300], [40, -300], [130, 20]] as const) {
      for (const style of ['elbow'] as const) {
        const nums = route({ rect: r(0, 0) }, { rect: r(x, y) }, style).d.split(/[MLQ]/).filter(Boolean).map((p) => p.split(' ').map(Number));
        const pts = nums.map((p) => p.slice(-2)), ok = pts.slice(1).every((p, i) => Math.abs(p[0]! - pts[i]![0]!) < 0.2 || Math.abs(p[1]! - pts[i]![1]!) < 0.2 || nums[i + 1]!.length === 4);
        expect(ok, `${x},${y}`).toBe(true);
      }
    }
  });
});
