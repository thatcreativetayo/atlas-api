type NodeRecord = { id: string; location: { coordinates: [number, number] }; verificationStatus: string };
type EdgeRecord = { id: string; fromNodeId: string; toNodeId: string; lengthMeters: number; accessStatus: string; verificationStatus: string; geometry: { coordinates: [number, number][] } };

function haversine(a: [number, number], b: [number, number]) {
  const rad = (value: number) => value * Math.PI / 180;
  const [lon1, lat1] = a;
  const [lon2, lat2] = b;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

export function findVerifiedWalkingRoute(nodes: NodeRecord[], edges: EdgeRecord[], originId: string, destinationId: string) {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  if (!nodeById.has(originId) || !nodeById.has(destinationId)) return null;
  const adjacency = new Map<string, { edge: EdgeRecord; next: string }[]>();
  for (const edge of edges) {
    if (edge.verificationStatus !== "verified" || edge.accessStatus !== "open") continue;
    if (!nodeById.has(edge.fromNodeId) || !nodeById.has(edge.toNodeId)) continue;
    adjacency.set(edge.fromNodeId, [...(adjacency.get(edge.fromNodeId) ?? []), { edge, next: edge.toNodeId }]);
    adjacency.set(edge.toNodeId, [...(adjacency.get(edge.toNodeId) ?? []), { edge, next: edge.fromNodeId }]);
  }
  const distances = new Map<string, number>([[originId, 0]]);
  const previous = new Map<string, { nodeId: string; edge: EdgeRecord }>();
  const pending = new Set(nodeById.keys());
  while (pending.size) {
    let current: string | undefined;
    let best = Number.POSITIVE_INFINITY;
    for (const id of pending) {
      const distance = distances.get(id) ?? Number.POSITIVE_INFINITY;
      if (distance < best) { best = distance; current = id; }
    }
    if (!current || !Number.isFinite(best)) break;
    if (current === destinationId) break;
    pending.delete(current);
    for (const { edge, next } of adjacency.get(current) ?? []) {
      if (!pending.has(next)) continue;
      const candidate = best + edge.lengthMeters;
      if (candidate < (distances.get(next) ?? Number.POSITIVE_INFINITY)) {
        distances.set(next, candidate);
        previous.set(next, { nodeId: current, edge });
      }
    }
  }
  const distance = distances.get(destinationId);
  if (distance === undefined) return null;
  const routeEdges: EdgeRecord[] = [];
  const routeNodes = [destinationId];
  let cursor = destinationId;
  while (cursor !== originId) {
    const step = previous.get(cursor);
    if (!step) return null;
    routeEdges.unshift(step.edge);
    cursor = step.nodeId;
    routeNodes.unshift(cursor);
  }
  const coordinates = routeEdges.flatMap((edge, index) => {
    const points = edge.geometry.coordinates;
    if (index > 0 && points.length && coordinatesLast(routeEdges[index - 1]!.geometry.coordinates) === coordinatesFirst(points)) return points.slice(1);
    return points;
  });
  return {
    distanceMeters: Math.round(distance),
    estimatedWalkingMinutes: Math.max(1, Math.round(distance / 78)),
    nodeIds: routeNodes,
    edgeIds: routeEdges.map((edge) => edge.id),
    geometry: { type: "LineString" as const, coordinates },
    confidence: "verified pedestrian segments only",
  };
}
function coordinatesFirst(points: [number, number][]) { return points[0]?.join(","); }
function coordinatesLast(points: [number, number][]) { return points.at(-1)?.join(","); }
