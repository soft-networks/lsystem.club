// eslint-disable-next-line
import createRawWorker from "worker-loader!comlink-loader/dist/comlink-worker-loader!./worker"; // inline loader
import { Remote, wrap } from "comlink";

import LSystem, { Axiom } from "@bvk/lsystem";
import { LSProps } from "../../lib/utils";
import { interpret2D, interpret3D } from "../../components/LSViewer/LSImageViewer/turtle";
import { toViewGeometry3D, ViewGeometry } from "../../components/LSViewer/LSImageViewer/gpu3d";

// Same chain comlink-loader builds, but we keep the raw Worker so a superseded run can be terminated
type WorkerAPI = Remote<typeof import("./worker")>;
interface LSWorker {
  raw: Worker;
  api: WorkerAPI;
  /** pooled workers are shared; a dedicated one belongs to a single run and dies with it */
  dedicated: boolean;
}
function spawnWorker(dedicated: boolean): LSWorker {
  const raw = createRawWorker();
  return { raw, api: wrap<typeof import("./worker")>(raw), dedicated };
}

// A small shared pool. Previously every run spawned a brand new worker (each one
// loading the whole bundle) and never terminated it, so pages with many previews,
// or lots of edits, piled up idle workers.
const poolSize = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
const pool: LSWorker[] = [];
let nextWorker = 0;
function getWorker(): LSWorker {
  if (pool.length < poolSize) {
    const w = spawnWorker(false);
    pool.push(w);
    return w;
  }
  const w = pool[nextWorker % pool.length];
  nextWorker++;
  return w;
}

/**
 * Where an L-system's iterations live. The letters stay in the worker that built them;
 * views ask for one iteration's turtle geometry (typed arrays, transferred) or axiom.
 */
export interface LSDataSource {
  getAxiom(iteration: number): Promise<Axiom>;
  getAllIterationsAsString(): Promise<string[]>;
  getGeometry(iteration: number, dim: 2 | 3, length: number, angle: number, strokeWeight: number): Promise<ViewGeometry>;
  /** letters per iteration, when known */
  letterCounts?: number[];
  workerMs?: number;
}

interface RemoteHandle {
  worker: LSWorker;
  id: number;
  computedIterations: number;
  letterCounts: number[];
  workerMs: number;
}
const remotes = new WeakMap<LSystem, RemoteHandle>();
let nextId = 1;

async function buildIn(worker: LSWorker, lSystemProps: LSProps): Promise<LSystem> {
  const id = nextId++;
  const newLS = new LSystem(lSystemProps.axiom, lSystemProps.productions, lSystemProps.iterations);
  const prepared = await worker.api.prepareLS(id, lSystemProps);
  remotes.set(newLS, { worker, id, computedIterations: prepared.iterations, letterCounts: prepared.letterCounts, workerMs: prepared.ms });
  return newLS;
}

/**
 * Builds the L-system in a pooled worker. The returned LSystem is parsed on the main thread
 * (cheap: productions, axiom, iteration count, used for e.g. auto view type) but holds
 * no iterations; use dataSourceFor(ls) to get at them.
 */
export const createLSInWorker = (lSystemProps: LSProps): Promise<LSystem> => buildIn(getWorker(), lSystemProps);

export interface LSRun {
  promise: Promise<LSystem>;
  /** Stop a run that is still in flight (its worker is terminated) */
  cancel(): void;
}
/**
 * Like createLSInWorker, but in a worker of its own, so a run that a newer edit supersedes
 * can be killed instead of queueing up. Call releaseLS on the result once it is replaced.
 */
export function startLSRun(lSystemProps: LSProps): LSRun {
  const worker = spawnWorker(true);
  let done = false;
  let rejectRun: (e: Error) => void = () => {};
  const cancelled = new Promise<never>((_, reject) => { rejectRun = reject; });
  const promise = Promise.race([buildIn(worker, lSystemProps), cancelled]).finally(() => { done = true; });
  return {
    promise,
    cancel: () => {
      if (done) return;
      worker.raw.terminate();
      rejectRun(new Error("cancelled"));
    },
  };
}

/** Free an L-system's worker-side data (and its worker, if it had its own) */
export function releaseLS(ls: LSystem) {
  const r = remotes.get(ls);
  if (!r) return;
  remotes.delete(ls);
  if (r.worker.dedicated) r.worker.raw.terminate();
  else r.worker.api.releaseLS(r.id);
}

export function dataSourceFor(ls: LSystem): LSDataSource {
  const found = remotes.get(ls);
  if (!found) return localSource(ls);
  const r = found;
  const ready = async () => {
    if (ls.iterations > r.computedIterations) {
      const p = await r.worker.api.extendLS(r.id, ls.iterations);
      r.computedIterations = p.iterations;
      r.letterCounts = p.letterCounts;
    }
  };
  return {
    get letterCounts() { return r.letterCounts; },
    workerMs: r.workerMs,
    getAxiom: async (i) => { await ready(); return r.worker.api.getAxiom(r.id, i); },
    getAllIterationsAsString: async () => { await ready(); return r.worker.api.getAllIterationsAsString(r.id); },
    getGeometry: async (i, dim, length, angle, strokeWeight) => {
      await ready();
      return r.worker.api.getGeometry(r.id, i, dim, length, angle, strokeWeight);
    },
  };
}

/** Fallback for an LSystem built on the main thread */
function localSource(ls: LSystem): LSDataSource {
  return {
    getAxiom: async (i) => ls.getIterationAsObject(i),
    getAllIterationsAsString: async () => ls.getAllIterationsAsString(),
    getGeometry: async (i, dim, length, angle, strokeWeight) => {
      const axiom = ls.getIterationAsObject(i);
      return dim === 3 ? toViewGeometry3D(interpret3D(axiom, length, angle, strokeWeight)) : interpret2D(axiom, length, angle, strokeWeight);
    },
  };
}

