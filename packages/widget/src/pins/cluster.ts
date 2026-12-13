// Clustering of nearby pins (widget design §6.5): greedy by grid cell; a pin within `radius` of
// a cluster's first member joins it. Pure, computed at settle only.

export interface PinPoint {
  id: string;
  x: number;
  y: number;
}

export interface PinCluster {
  first: string;
  members: string[];
}

/** Points in pin-number order; returns only clusters of two or more. */
export function clusterPoints(points: readonly PinPoint[], radius = 24): PinCluster[] {
  const cells = new Map<string, { first: PinPoint; members: string[] }[]>();
  const all: { first: PinPoint; members: string[] }[] = [];
  const cellOf = (v: number) => Math.floor(v / radius);
  const r2 = radius * radius;
  for (const p of points) {
    const cx = cellOf(p.x);
    const cy = cellOf(p.y);
    let joined: { first: PinPoint; members: string[] } | null = null;
    for (let dx = -1; dx <= 1 && !joined; dx++) {
      for (let dy = -1; dy <= 1 && !joined; dy++) {
        for (const c of cells.get(`${cx + dx},${cy + dy}`) ?? []) {
          const ddx = c.first.x - p.x;
          const ddy = c.first.y - p.y;
          if (ddx * ddx + ddy * ddy <= r2) {
            joined = c;
            break;
          }
        }
      }
    }
    if (joined) joined.members.push(p.id);
    else {
      const c = { first: p, members: [p.id] };
      all.push(c);
      const key = `${cx},${cy}`;
      const list = cells.get(key);
      if (list) list.push(c);
      else cells.set(key, [c]);
    }
  }
  return all
    .filter((c) => c.members.length > 1)
    .map((c) => ({ first: c.first.id, members: c.members }));
}
