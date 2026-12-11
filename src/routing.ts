type NodeRecord = { id: string; location: { coordinates: [number, number] }; verificationStatus: string };
type EdgeRecord = {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  lengthMeters: number;
  accessStatus: string;
  verificationStatus: string;
  geometry: { coordinates: [number, number][] };
};

type QueueItem = { id: string; distance: number };

class MinQueue {
  private items: QueueItem[] = [];
  get size() { return this.items.length; }
  push(item: QueueItem) {
    this.items.push(item);
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.items[parent]!.distance <= item.distance) break;
      this.items[index] = this.items[parent]!;
      index = parent;
    }
    this.items[index] = item;
  }
  pop(): QueueItem | undefined {
    const first = this.items[0];
    const last = this.items.pop();
    if (!first || !last || !this.items.length) return first;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      if (left >= this.items.length) break;
      const child = right < this.items.length && this.items[right]!.distance < this.items[left]!.distance ? right : left;
      if (this.items[child]!.distance >= last.distance) break;
      this.items[index] = this.items[child]!;
      index = child;
    }
    this.items[index] = last;
    return first;
  }
}

export function findVerifiedWalkingRoute(nodes: NodeRecord[], edges: EdgeRecord[], originId: string, destinationId: string) {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  if (!nodeById.has(originId) || !nodeById.has(destinationId)) return null;
  if (originId === destinationId) {
    const point = nodeById.get(originId)!.location.coordinates;
    return {
      distanceMeters: 0,
      estimatedWalkingMinutes: 0,
      nodeIds: [originId],
      edgeIds: [],
      geometry: { type: "LineString" as const, coordinates: [point] },
      confidence: "verified pedestrian segments only",
    };
  }

  const adjacency = new Map<string, { edge: EdgeRecord; next: string }[]>();
  for (const edge of edges) {
    if (edge.verificationStatus !== "verified" || edge.accessStatus !== "open") continue;
    if (!nodeById.has(edge.fromNodeId) || !nodeById.has(edge.toNodeId)) continue;
    adjacency.set(edge.fromNodeId, [...(adjacency.get(edge.fromNodeId) ?? []), { edge, next: edge.toNodeId }]);
    adjacency.set(edge.toNodeId, [...(adjacency.get(edge.toNodeId) ?? []), { edge, next: edge.fromNodeId }]);
  }

  const distances = new Map<string, number>([[originId, 0]]);
  const previous = new Map<string, { nodeId: string; edge: EdgeRecord }>();
  const queue = new MinQueue();
  queue.push({ id: originId, distance: 0 });

  while (queue.size) {
    const current = queue.pop()!;
    if (current.distance !== distances.get(current.id)) continue;
    if (current.id === destinationId) break;
    for (const { edge, next } of adjacency.get(current.id) ?? []) {
      const candidate = current.distance + edge.lengthMeters;
      if (candidate < (distances.get(next) ?? Number.POSITIVE_INFINITY)) {
        distances.set(next, candidate);
        previous.set(next, { nodeId: current.id, edge });
        queue.push({ id: next, distance: candidate });
      }
    }
  }

  const distance = distances.get(destinationId);
  if (distance === undefined) return null;
  const routeNodes = [destinationId];
  const routeSteps: { edge: EdgeRecord; from: string; to: string }[] = [];
  let cursor = destinationId;
  while (cursor !== originId) {
    const step = previous.get(cursor);
    if (!step) return null;
    routeSteps.unshift({ edge: step.edge, from: step.nodeId, to: cursor });
    cursor = step.nodeId;
    routeNodes.unshift(cursor);
  }

  const coordinates: [number, number][] = [];
  for (const { edge, from } of routeSteps) {
    const forward = edge.fromNodeId === from;
    const points = forward ? edge.geometry.coordinates : [...edge.geometry.coordinates].reverse();
    const last = coordinates.at(-1);
    const start = points[0];
    const alreadyConnected = last && start && last[0] === start[0] && last[1] === start[1];
    coordinates.push(...(alreadyConnected ? points.slice(1) : points));
  }

  return {
    distanceMeters: Math.round(distance),
    estimatedWalkingMinutes: Math.max(1, Math.round(distance / 78)),
    nodeIds: routeNodes,
    edgeIds: routeSteps.map(({ edge }) => edge.id),
    geometry: { type: "LineString" as const, coordinates },
    confidence: "verified pedestrian segments only",
  };
}
