import { Axiom, ParamsValue } from "@bvk/lsystem";

/**
 * Turtle interpretation, done once per axiom and cached.
 *
 * Interpreting an axiom used to happen inside the p5 draw call: every F was a
 * p.line() with its own push/translate/rotate, re-run on every pan, zoom or
 * rotate. Instead we walk the axiom once, in plain math, into flat
 * Float32Arrays of line segments grouped into "runs" that share a stroke
 * color + weight. Drawing is then one path (2D) or one shape (3D) per run.
 *
 * The math mirrors p5's own matrix conventions (angleMode DEGREES), so the
 * output matches what drawChar.ts used to draw. drawChar.ts is kept as the
 * reference for what each character means.
 */

/** Stroke color: undefined = default black, otherwise HSB triple */
export type TurtleColor = [number, number, number] | undefined;

export interface TurtleRun {
  start: number; // first segment index
  end: number; // one past last segment index
  color: TurtleColor;
  weight: number;
}

export interface TurtleGeometry {
  dim: 2 | 3;
  /** 2D: x1,y1,x2,y2 per segment. 3D: x1,y1,z1,x2,y2,z2 per segment. */
  segments: Float32Array;
  segmentCount: number;
  runs: TurtleRun[];
  ellipses2D: { x: number; y: number; d: number; color: TurtleColor; weight: number }[];
  /** 3D 'E' discs: size = diameter, colored by the current # color (fillHue unused, NaN) */
  ellipses3D: TurtleInstances;
  /** 3D 'M' models: size = scale */
  models3D: TurtleInstances;
}

/**
 * Flat, transferable per-instance data (so a worker can hand it over without copying,
 * and a GPU viewer can upload it as-is). Instance i uses:
 *   mats[16i..16i+15]  column-major local matrix (p5 conventions)
 *   size[i], fillHue[i] (NaN = none), weight[i]
 *   color[3i..3i+2]    HSB stroke color, NaN = default (black)
 */
export interface TurtleInstances {
  count: number;
  mats: Float32Array;
  size: Float32Array;
  fillHue: Float32Array;
  color: Float32Array;
  weight: Float32Array;
}

class InstanceBuffer implements TurtleInstances {
  count = 0;
  mats = new Float32Array(16 * 64);
  size = new Float32Array(64);
  fillHue = new Float32Array(64);
  color = new Float32Array(3 * 64);
  weight = new Float32Array(64);
  push(m: number[], size: number, fillHue: number, color: TurtleColor, weight: number) {
    if (this.count === this.size.length) {
      const grow = (a: Float32Array) => { const n = new Float32Array(a.length * 2); n.set(a); return n; };
      this.mats = grow(this.mats); this.size = grow(this.size); this.fillHue = grow(this.fillHue);
      this.color = grow(this.color); this.weight = grow(this.weight);
    }
    const i = this.count++;
    this.mats.set(m, i * 16);
    this.size[i] = size;
    this.fillHue[i] = fillHue;
    this.color[i * 3] = color ? color[0] : NaN;
    this.color[i * 3 + 1] = color ? color[1] : NaN;
    this.color[i * 3 + 2] = color ? color[2] : NaN;
    this.weight[i] = weight;
  }
  /** Trim to count, as plain data (so it survives structured clone) */
  done(): TurtleInstances {
    const n = this.count;
    return {
      count: n,
      mats: this.mats.slice(0, n * 16),
      size: this.size.slice(0, n),
      fillHue: this.fillHue.slice(0, n),
      color: this.color.slice(0, n * 3),
      weight: this.weight.slice(0, n),
    };
  }
}

export function emptyInstances(): TurtleInstances {
  return new InstanceBuffer().done();
}

/** Instance color back to a TurtleColor */
export function instanceColor(inst: TurtleInstances, i: number): TurtleColor {
  const h = inst.color[i * 3];
  return isNaN(h) ? undefined : [h, inst.color[i * 3 + 1], inst.color[i * 3 + 2]];
}

/** Every ArrayBuffer in a geometry, for zero-copy transfer out of a worker */
export function geometryBuffers(g: TurtleGeometry): ArrayBuffer[] {
  const out: ArrayBuffer[] = [g.segments.buffer as ArrayBuffer];
  for (const inst of [g.ellipses3D, g.models3D]) {
    out.push(inst.mats.buffer as ArrayBuffer, inst.size.buffer as ArrayBuffer, inst.fillHue.buffer as ArrayBuffer,
      inst.color.buffer as ArrayBuffer, inst.weight.buffer as ArrayBuffer);
  }
  return out;
}

const DEG = Math.PI / 180;

/** Same numeric-param rule the viewers used: a single numeric param overrides length/angle */
/** nth param as a number, or undefined if missing / not a number */
function numParam(params: ParamsValue | undefined, i: number): number | undefined {
  if (!params || params[i] === undefined) return undefined;
  const v = parseFloat(params[i] + "");
  return isNaN(v) ? undefined : v;
}

/**
 * #(hue, sat, bright): color for everything after it (lines and E fills).
 * sat/bright default to 100. Plain # (no params) = back to black, unfilled.
 */
function parseColor(params: ParamsValue | undefined): TurtleColor {
  const h = numParam(params, 0);
  if (h === undefined) return undefined;
  return [h, numParam(params, 1) ?? 100, numParam(params, 2) ?? 100];
}

function letterValue(params: ParamsValue | undefined): number | undefined {
  if (!params || params.length !== 1) return undefined;
  const v = parseFloat(params[0] + "");
  return isNaN(v) ? undefined : v;
}

class SegmentBuffer {
  data: Float32Array;
  count = 0;
  constructor(private stride: number, initial = 1024) {
    this.data = new Float32Array(initial * stride);
  }
  ensure() {
    if ((this.count + 1) * this.stride > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
  }
}

class RunTracker {
  runs: TurtleRun[] = [];
  private current: TurtleRun | undefined;
  constructor(private segs: SegmentBuffer) {}
  /** Call before adding a segment with the given style */
  style(color: TurtleColor, weight: number) {
    const c = this.current;
    if (c && c.weight === weight && sameColor(c.color, color)) return;
    if (c) c.end = this.segs.count;
    this.current = { start: this.segs.count, end: this.segs.count, color, weight };
    this.runs.push(this.current);
  }
  finish() {
    if (this.current) this.current.end = this.segs.count;
    this.runs = this.runs.filter((r) => r.end > r.start);
  }
}

function sameColor(a: TurtleColor, b: TurtleColor) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

export function interpret2D(axiom: Axiom, length: number, angle: number, strokeWeight: number): TurtleGeometry {
  const segs = new SegmentBuffer(4);
  const runs = new RunTracker(segs);
  const ellipses2D: TurtleGeometry["ellipses2D"] = [];
  // Turtle state; matches p5 2D: a uniform-scale frame is just position + heading
  let x = 0, y = 0, h = 0;
  let color: TurtleColor = undefined;
  let weight = strokeWeight;
  const stack: [number, number, number, TurtleColor, number][] = [];

  for (let i = 0; i < axiom.length; i++) {
    const letter = axiom[i];
    const val = letterValue(letter.params);
    const l = val || length;
    const a = val || angle;
    switch (letter.symbol) {
      case "F": {
        const nx = x + Math.cos(h) * l, ny = y + Math.sin(h) * l;
        runs.style(color, weight);
        segs.ensure();
        const o = segs.count * 4, d = segs.data;
        d[o] = x; d[o + 1] = y; d[o + 2] = nx; d[o + 3] = ny;
        segs.count++;
        x = nx; y = ny;
        break;
      }
      case "f":
        x += Math.cos(h) * l; y += Math.sin(h) * l;
        break;
      case "+": h += a * DEG; break;
      case "-": h -= a * DEG; break;
      case "~": h += Math.random() * a * DEG; break;
      case "[": stack.push([x, y, h, color, weight]); break;
      case "]": {
        const s = stack.pop();
        if (s) [x, y, h, color, weight] = s;
        break;
      }
      case "E": {
        // E or E(size): circle whose bottom sits on the turtle, extending forward
        const d = numParam(letter.params, 0) ?? length;
        ellipses2D.push({ x: x + Math.cos(h) * d / 2, y: y + Math.sin(h) * d / 2, d, color, weight });
        break;
      }
      case "!": weight = l; break;
      case "#": color = parseColor(letter.params); break;
    }
  }
  runs.finish();
  return {
    dim: 2, segments: segs.data.slice(0, segs.count * 4), segmentCount: segs.count, runs: runs.runs, ellipses2D,
    ellipses3D: emptyInstances(), models3D: emptyInstances(),
  };
}

// --- 3D: column-major 4x4, post-multiplied, same as p5.Matrix ---
function identity(): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
/** m = m * R(axis, rad), same formula as p5.Matrix.rotate */
function rotate(m: number[], rad: number, x: number, y: number, z: number) {
  const sA = Math.sin(rad), cA = Math.cos(rad), tA = 1 - cA;
  const b00 = x * x * tA + cA, b01 = y * x * tA + z * sA, b02 = z * x * tA - y * sA;
  const b10 = x * y * tA - z * sA, b11 = y * y * tA + cA, b12 = z * y * tA + x * sA;
  const b20 = x * z * tA + y * sA, b21 = y * z * tA - x * sA, b22 = z * z * tA + cA;
  for (let r = 0; r < 4; r++) {
    const a0 = m[r], a1 = m[4 + r], a2 = m[8 + r];
    m[r] = a0 * b00 + a1 * b01 + a2 * b02;
    m[4 + r] = a0 * b10 + a1 * b11 + a2 * b12;
    m[8 + r] = a0 * b20 + a1 * b21 + a2 * b22;
  }
}
/** m = m * T(0, l, 0) */
function forward(m: number[], l: number) {
  m[12] += m[4] * l; m[13] += m[5] * l; m[14] += m[6] * l; m[15] += m[7] * l;
}

export function interpret3D(axiom: Axiom, length: number, angle: number, strokeWeight: number): TurtleGeometry {
  const segs = new SegmentBuffer(6);
  const runs = new RunTracker(segs);
  const ellipses3D = new InstanceBuffer();
  const models3D = new InstanceBuffer();
  let m = identity();
  let color: TurtleColor = undefined;
  let weight = strokeWeight;
  const stack: [number[], TurtleColor, number][] = [];

  for (let i = 0; i < axiom.length; i++) {
    const letter = axiom[i];
    const val = letterValue(letter.params);
    const l = val || length;
    const a = (val || angle) * DEG;
    switch (letter.symbol) {
      case "F": {
        runs.style(color, weight);
        segs.ensure();
        const o = segs.count * 6, d = segs.data;
        d[o] = m[12]; d[o + 1] = m[13]; d[o + 2] = m[14];
        forward(m, l);
        d[o + 3] = m[12]; d[o + 4] = m[13]; d[o + 5] = m[14];
        segs.count++;
        break;
      }
      case "f": forward(m, l); break;
      case "[": stack.push([m.slice(), color, weight]); break;
      case "]": {
        const s = stack.pop();
        if (s) [m, color, weight] = s;
        break;
      }
      case "+": rotate(m, a, 0, 0, 1); break;
      case "-": rotate(m, -a, 0, 0, 1); break;
      case "&": rotate(m, a, 1, 0, 0); break;
      case "^": rotate(m, -a, 1, 0, 0); break;
      case "'": rotate(m, a, 0, 1, 0); break;
      case "/": rotate(m, -a, 0, 1, 0); break;
      case "~":
        rotate(m, Math.random() * a, 1, 0, 0);
        rotate(m, Math.random() * a, 0, 1, 0);
        rotate(m, Math.random() * a, 0, 0, 1);
        break;
      case "E": {
        // E or E(size): size only; color comes from the last #.
        // The disc's bottom sits on the turtle, extending forward.
        const d = numParam(letter.params, 0) ?? length;
        const c = m.slice();
        forward(c, d / 2);
        ellipses3D.push(c, d, NaN, color, weight);
        break;
      }
      case "!": weight = l; break;
      case "#": color = parseColor(letter.params); break;
      case "M": {
        const p = letter.params;
        models3D.push(m, p && p[0] ? parseFloat(p[0] as string) : 0.1, NaN, color, weight);
        break;
      }
    }
  }
  runs.finish();
  return {
    dim: 3, segments: segs.data.slice(0, segs.count * 6), segmentCount: segs.count, runs: runs.runs, ellipses2D: [],
    ellipses3D: ellipses3D.done(), models3D: models3D.done(),
  };
}
