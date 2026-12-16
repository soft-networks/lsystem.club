/* ./worker/worker.ts
 *
 * The worker builds the L-system and keeps it. The main thread never receives the
 * letters in bulk: it asks for one iteration's turtle geometry (flat typed arrays,
 * transferred without copying), or a single iteration's axiom when a view needs it.
 */

import LSystem, { Axiom } from "@bvk/lsystem";
import { transfer } from "comlink";
import { LSProps } from "../../lib/utils";
import { interpret2D, interpret3D } from "../../components/LSViewer/LSImageViewer/turtle";
import { toViewGeometry3D, viewGeometryBuffers, ViewGeometry } from "../../components/LSViewer/LSImageViewer/gpu3d";

// A few L-systems per worker; previews are small, and the editor only needs the latest
const MAX_CACHED = 6;
const cache = new Map<number, LSystem>();

function get(id: number): LSystem {
  const ls = cache.get(id);
  if (!ls) throw new Error(`L-system ${id} is no longer in this worker`);
  // refresh LRU position
  cache.delete(id);
  cache.set(id, ls);
  return ls;
}

export interface PreparedLS {
  iterations: number;
  letterCounts: number[];
  ms: number;
}

export function prepareLS(id: number, data: LSProps): PreparedLS {
  const t = performance.now();
  const ls = new LSystem(data.axiom, data.productions, data.iterations);
  ls.iterate();
  cache.set(id, ls);
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as number);
  return {
    iterations: ls.iterations,
    letterCounts: ls.outputs.map((o) => o.length),
    ms: performance.now() - t,
  };
}

/** Raise the iteration count of an existing L-system (only computes the new iterations) */
export function extendLS(id: number, iterations: number): PreparedLS {
  const t = performance.now();
  const ls = get(id);
  ls.setIterations(iterations);
  ls.iterate();
  return { iterations: ls.iterations, letterCounts: ls.outputs.map((o) => o.length), ms: performance.now() - t };
}

export function getAxiom(id: number, iteration: number): Axiom {
  return get(id).getIterationAsObject(iteration);
}

export function getAllIterationsAsString(id: number): string[] {
  return get(id).getAllIterationsAsString();
}

export function getGeometry(
  id: number,
  iteration: number,
  dim: 2 | 3,
  length: number,
  angle: number,
  strokeWeight: number
): ViewGeometry & { ms: number } {
  const t = performance.now();
  const axiom = get(id).getIterationAsObject(iteration);
  const g = dim === 3 ? toViewGeometry3D(interpret3D(axiom, length, angle, strokeWeight)) : interpret2D(axiom, length, angle, strokeWeight);
  return transfer({ ...g, ms: performance.now() - t }, viewGeometryBuffers(g));
}

export function releaseLS(id: number) {
  cache.delete(id);
}
