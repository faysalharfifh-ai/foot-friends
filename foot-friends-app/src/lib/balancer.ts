export interface PlayerRating {
  id: number;
  name: string;
  is_gk: boolean;
  waitlist: boolean;
  sort_order: number;
  atk: number;
  def: number;
  tpl: number;
  amb: number;
  stm: number;
}

export function publicAvg(p: PlayerRating): number {
  return (p.atk + p.def + p.tpl + p.stm) / 4;
}

export function overallAvg(p: PlayerRating): number {
  return (p.atk + p.def + p.tpl + p.amb + p.stm) / 5;
}

export interface SplitResult {
  redIds: number[];
  whiteIds: number[];
  score: number;
  diff: number;
  atkDiff: number;
  defDiff: number;
  ambDiff: number;
}

export function computeTopSplits(players12: PlayerRating[], limit = 10): SplitResult[] {
  if (players12.length !== 12) return [];
  const splits: SplitResult[] = [];

  function combine(idx: number, redIdx: number[]) {
    if (redIdx.length === 6) {
      const redSet = new Set(redIdx);
      const red = redIdx.map((i) => players12[i]);
      const white = players12.filter((_, i) => !redSet.has(i));

      const sumR = red.reduce((s, p) => s + overallAvg(p), 0);
      const sumW = white.reduce((s, p) => s + overallAvg(p), 0);
      const atkR = red.reduce((s, p) => s + p.atk, 0) / 6;
      const atkW = white.reduce((s, p) => s + p.atk, 0) / 6;
      const defR = red.reduce((s, p) => s + p.def, 0) / 6;
      const defW = white.reduce((s, p) => s + p.def, 0) / 6;
      const ambR = red.reduce((s, p) => s + p.amb, 0) / 6;
      const ambW = white.reduce((s, p) => s + p.amb, 0) / 6;
      const gkPenalty =
        Math.abs(red.filter((p) => p.is_gk).length - white.filter((p) => p.is_gk).length) * 1.5;

      const diff = Math.abs(sumR - sumW);
      const atkDiff = Math.abs(atkR - atkW);
      const defDiff = Math.abs(defR - defW);
      const ambDiff = Math.abs(ambR - ambW);

      splits.push({
        redIds: red.map((p) => p.id),
        whiteIds: white.map((p) => p.id),
        score: diff + atkDiff * 0.9 + defDiff * 0.9 + ambDiff * 0.8 + gkPenalty,
        diff,
        atkDiff,
        defDiff,
        ambDiff,
      });
      return;
    }

    for (let i = idx; i < 12; i++) {
      redIdx.push(i);
      combine(i + 1, redIdx);
      redIdx.pop();
    }
  }

  combine(1, [0]);
  splits.sort((a, b) => a.score - b.score);
  return splits.slice(0, limit);
}