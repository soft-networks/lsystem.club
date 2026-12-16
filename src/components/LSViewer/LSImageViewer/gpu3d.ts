import { emptyInstances, geometryBuffers, instanceColor, TurtleColor, TurtleGeometry, TurtleInstances } from "./turtle";

/**
 * GPU-ready instance data for the three.js 3D viewer, built from the turtle's 3D output.
 * Runs in the worker, so the main thread only wraps these arrays in InstancedBufferAttributes.
 *
 * Every matrix is column-major (three's Matrix4.elements / p5.Matrix layout), in turtle space.
 * The viewer mirrors x to match the old p5 view.
 */
export interface GPUInstances {
  count: number;
  /** 16 floats per instance */
  matrices: Float32Array;
  /** 3 floats (0..1 RGB) per instance */
  colors: Float32Array;
}
export interface GPUGeometry3D {
  /** Unit open cylinder, y from 0 to 1, radius 1 */
  stems: GPUInstances;
  /** Unit disc (diameter 1) in the local XY plane */
  discs: GPUInstances;
  /** Unit box */
  boxes: GPUInstances;
  /** min xyz, max xyz in turtle space */
  bbox: [number, number, number, number, number, number];
}

/** p5 HSB (360 / 100 / 100) to 0..1 RGB. p5 clamps out-of-range values, so we do too. */
export function hsbToRgb(h: number, s: number, b: number, out: Float32Array, o: number) {
  h = Math.min(360, Math.max(0, h)) % 360;
  s = Math.min(100, Math.max(0, s)) / 100;
  b = Math.min(100, Math.max(0, b)) / 100;
  const c = b * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, bl = 0;
  if (hp < 1) { r = c; g = x; }
  else if (hp < 2) { r = x; g = c; }
  else if (hp < 3) { g = c; bl = x; }
  else if (hp < 4) { g = x; bl = c; }
  else if (hp < 5) { r = x; bl = c; }
  else { r = c; bl = x; }
  const m = b - c;
  out[o] = r + m; out[o + 1] = g + m; out[o + 2] = bl + m;
}

function setColor(c: TurtleColor, out: Float32Array, o: number) {
  if (!c) { out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; return; }
  hsbToRgb(c[0], c[1], c[2], out, o);
}

export function buildGPUGeometry3D(g: TurtleGeometry): GPUGeometry3D {
  const n = g.segmentCount;
  const seg = g.segments;
  const sm = new Float32Array(n * 16);
  const sc = new Float32Array(n * 3);
  const bbox: GPUGeometry3D["bbox"] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const grow = (x: number, y: number, z: number) => {
    if (x < bbox[0]) bbox[0] = x; if (y < bbox[1]) bbox[1] = y; if (z < bbox[2]) bbox[2] = z;
    if (x > bbox[3]) bbox[3] = x; if (y > bbox[4]) bbox[4] = y; if (z > bbox[5]) bbox[5] = z;
  };

  for (const run of g.runs) {
    const r = Math.max(run.weight, 0) / 2;
    const rgb = new Float32Array(3);
    setColor(run.color, rgb, 0);
    for (let s = run.start; s < run.end; s++) {
      const i = s * 6;
      const x0 = seg[i], y0 = seg[i + 1], z0 = seg[i + 2];
      let dx = seg[i + 3] - x0, dy = seg[i + 4] - y0, dz = seg[i + 5] - z0;
      grow(x0, y0, z0); grow(seg[i + 3], seg[i + 4], seg[i + 5]);
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const o = s * 16;
      if (len > 0) { dx /= len; dy /= len; dz /= len; } else { dy = 1; }
      // a = normalize(cross(d, ref)), ref = whichever axis d is least aligned with
      let ax, ay, az;
      if (Math.abs(dy) < 0.9) { ax = -dz; ay = 0; az = dx; } // cross(d, (0,1,0))
      else { ax = 0; ay = dz; az = -dy; } // cross(d, (1,0,0))
      const al = Math.sqrt(ax * ax + ay * ay + az * az);
      ax /= al; ay /= al; az /= al;
      // b = cross(a, d)
      const bx = ay * dz - az * dy, by = az * dx - ax * dz, bz = ax * dy - ay * dx;
      sm[o] = ax * r; sm[o + 1] = ay * r; sm[o + 2] = az * r; sm[o + 3] = 0;
      sm[o + 4] = dx * len; sm[o + 5] = dy * len; sm[o + 6] = dz * len; sm[o + 7] = 0;
      sm[o + 8] = bx * r; sm[o + 9] = by * r; sm[o + 10] = bz * r; sm[o + 11] = 0;
      sm[o + 12] = x0; sm[o + 13] = y0; sm[o + 14] = z0; sm[o + 15] = 1;
      const co = s * 3;
      sc[co] = rgb[0]; sc[co + 1] = rgb[1]; sc[co + 2] = rgb[2];
    }
  }

  // E: filled disc of diameter size, colored by its fill hue if given, else the stroke color
  const discs = scaledInstances(g.ellipses3D, 1, (inst, i, out, o) => {
    const fh = inst.fillHue[i];
    if (!isNaN(fh)) hsbToRgb(fh, 100, 100, out, o);
    else setColor(instanceColor(inst, i), out, o);
  }, grow);
  // M: p5 drew scale(s) then box(100)
  const boxes = scaledInstances(g.models3D, 100, (inst, i, out, o) => setColor(instanceColor(inst, i), out, o), grow);

  if (!isFinite(bbox[0])) bbox.splice(0, 6, 0, 0, 0, 0, 0, 0);
  return { stems: { count: n, matrices: sm, colors: sc }, discs, boxes, bbox };
}

function scaledInstances(
  inst: TurtleInstances,
  unit: number,
  color: (inst: TurtleInstances, i: number, out: Float32Array, o: number) => void,
  grow: (x: number, y: number, z: number) => void
): GPUInstances {
  const n = inst.count;
  const m = new Float32Array(n * 16);
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const k = inst.size[i] * unit;
    const o = i * 16;
    for (let j = 0; j < 12; j++) m[o + j] = inst.mats[o + j] * k;
    m[o + 12] = inst.mats[o + 12]; m[o + 13] = inst.mats[o + 13]; m[o + 14] = inst.mats[o + 14]; m[o + 15] = inst.mats[o + 15];
    grow(m[o + 12], m[o + 13], m[o + 14]);
    color(inst, i, c, i * 3);
  }
  return { count: n, matrices: m, colors: c };
}

export function gpuBuffers(g: GPUGeometry3D): ArrayBuffer[] {
  return [g.stems, g.discs, g.boxes].flatMap((x) => [x.matrices.buffer as ArrayBuffer, x.colors.buffer as ArrayBuffer]);
}

/** What views receive: 2D turtle output, or (3D) the GPU instance data with the raw turtle arrays left empty */
export type ViewGeometry = TurtleGeometry & { gpu?: GPUGeometry3D };

/** 3D: build the GPU data and drop the raw turtle arrays the GPU viewer does not need */
export function toViewGeometry3D(g: TurtleGeometry): ViewGeometry {
  const gpu = buildGPUGeometry3D(g);
  return { ...g, segments: new Float32Array(0), runs: [], ellipses3D: emptyInstances(), models3D: emptyInstances(), gpu };
}

export function viewGeometryBuffers(g: ViewGeometry): ArrayBuffer[] {
  return [...geometryBuffers(g), ...(g.gpu ? gpuBuffers(g.gpu) : [])];
}
