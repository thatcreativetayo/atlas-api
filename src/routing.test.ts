import test from "node:test";
import assert from "node:assert/strict";
import { findVerifiedWalkingRoute } from "./routing.js";

const nodes = [
  { id: "a", location: { coordinates: [8.9, 9.9] as [number, number] }, verificationStatus: "verified" },
  { id: "b", location: { coordinates: [8.91, 9.91] as [number, number] }, verificationStatus: "verified" },
  { id: "c", location: { coordinates: [8.92, 9.92] as [number, number] }, verificationStatus: "verified" },
];
const edge = (id: string, fromNodeId: string, toNodeId: string, lengthMeters: number, accessStatus = "open", verificationStatus = "verified") => ({
  id, fromNodeId, toNodeId, lengthMeters, accessStatus, verificationStatus,
  geometry: { coordinates: (fromNodeId === "a" ? [[8.9, 9.9], [8.91, 9.91]] : [[8.91, 9.91], [8.92, 9.92]]) as [number, number][] },
});

test("finds a verified open route and reverses edge geometry when travelling backwards", () => {
  const route = findVerifiedWalkingRoute(nodes, [edge("ab", "a", "b", 100), edge("bc", "b", "c", 80)], "c", "a");
  assert.equal(route?.distanceMeters, 180);
  assert.deepEqual(route?.nodeIds, ["c", "b", "a"]);
  assert.deepEqual(route?.geometry.coordinates, [[8.92, 9.92], [8.91, 9.91], [8.9, 9.9]]);
});

test("does not traverse closed, restricted or unverified segments", () => {
  assert.equal(findVerifiedWalkingRoute(nodes, [edge("ab", "a", "b", 100, "closed")], "a", "b"), null);
  assert.equal(findVerifiedWalkingRoute(nodes, [edge("ab", "a", "b", 100, "open", "candidate")], "a", "b"), null);
});

test("returns null for disconnected nodes and a zero-distance route for identical endpoints", () => {
  assert.equal(findVerifiedWalkingRoute(nodes, [], "a", "c"), null);
  assert.equal(findVerifiedWalkingRoute(nodes, [], "a", "a")?.distanceMeters, 0);
});
