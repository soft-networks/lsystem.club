import p5 from "p5";
import LSImageViewerBasic, { LSImageViewerBasicProps, LSImageViewerBasicState } from "./LSImageViewerBasic";
import { instanceColor, interpret3D, TurtleColor, TurtleGeometry } from "./turtle";

interface RotationalState {
  yaw: number; // degrees, around the plant's up axis
  pitch: number; // degrees, tilt toward / away from the viewer
}
type LSImageViewer3DState = LSImageViewerBasicState & RotationalState;

export default class LSImageViewer3D extends LSImageViewerBasic<LSImageViewer3DState> {
  canvasType: "webgl" | "p2d" = "webgl";
  canvasID = "CANVAS-P53D";
  models: p5.Geometry[] = []; // used by subclasses that load .obj models (see Examples/Lilac)
  // Turtle output is cached, so rotate / pan / zoom only re-draws, never re-interprets
  private geometry: TurtleGeometry | undefined;
  private geometryKey: unknown[] = [];

  constructor(props: LSImageViewerBasicProps) {
    super(props);
    this.state = {
      ...this.state,
      yaw: 0,
      pitch: 0,
    };
  }

  preload = (p: p5) => {};
  rotateToUp = () => {
    let p = this.p5Context;
    if (!p) return;
    p.rotateX(this.state.pitch);
    p.rotateZ(180);
    p.rotateY(this.state.yaw);
  };
  moveToCanvasCenter = () => {};
  navigationHint = "drag to orbit · shift-drag to pan · scroll to zoom · double-click to reset";
  /** Plain drag orbits: horizontal spins around the plant's up axis, vertical tilts. */
  onDrag = (dx: number, dy: number) => {
    const pitch = Math.max(-89, Math.min(89, this.state.pitch - dy * 0.4));
    this.setState({ yaw: this.state.yaw + dx * 0.4, pitch });
  };
  resetView = () => {
    this.setState({
      localScale: this.props.gfxProps.width / 600,
      localCenter: this.props.gfxProps.center,
      yaw: 0,
      pitch: 0,
    });
  };
  getGeometry = (): TurtleGeometry | undefined => {
    const { axiom, gfxProps, geometry } = this.props;
    if (geometry) return geometry;
    if (axiom === undefined) return undefined;
    const key = [axiom, gfxProps.length, gfxProps.angle, gfxProps.strokeWeight];
    if (!this.geometry || key.some((k, i) => k !== this.geometryKey[i])) {
      this.geometry = interpret3D(axiom, gfxProps.length, gfxProps.angle, gfxProps.strokeWeight);
      this.geometryKey = key;
    }
    return this.geometry;
  };

  drawCurrentAxiom = (p: p5) => {
    const g = this.getGeometry();
    if (!g) return;
    p.background(100, 0, 100);
    p.noFill();
    const setStroke = (c: TurtleColor, weight: number) => {
      if (c) p.stroke(c[0], c[1], c[2]);
      else p.stroke(0, 0, 0);
      p.strokeWeight(weight);
    };

    // One immediate-mode LINES shape per color/weight run, instead of one p.line() per segment
    const d = g.segments;
    for (const run of g.runs) {
      setStroke(run.color, run.weight);
      p.beginShape(p.LINES);
      for (let s = run.start; s < run.end; s++) {
        const o = s * 6;
        p.vertex(d[o], d[o + 1], d[o + 2]);
        p.vertex(d[o + 3], d[o + 4], d[o + 5]);
      }
      p.endShape();
    }
    const es = g.ellipses3D;
    for (let i = 0; i < es.count; i++) {
      p.push();
      (p as any).applyMatrix(...Array.from(es.mats.subarray(i * 16, i * 16 + 16)));
      setStroke(instanceColor(es, i), es.weight[i]);
      if (!isNaN(es.fillHue[i])) p.fill(es.fillHue[i], 100, 100);
      p.ellipse(0, 0, es.size[i], es.size[i]);
      p.noFill();
      p.pop();
    }
    const ms = g.models3D;
    for (let i = 0; i < ms.count; i++) {
      p.push();
      (p as any).applyMatrix(...Array.from(ms.mats.subarray(i * 16, i * 16 + 16)));
      setStroke(instanceColor(ms, i), ms.weight[i]);
      p.scale(ms.size[i]);
      p.box(100);
      p.pop();
    }
    p.noLoop();
  };
}
