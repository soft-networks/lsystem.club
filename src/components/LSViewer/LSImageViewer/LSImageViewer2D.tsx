import p5 from "p5";
import LSImageViewerBasic from "./LSImageViewerBasic";
import { interpret2D, TurtleColor, TurtleGeometry } from "./turtle";

export default class LSImageViewer2D extends LSImageViewerBasic {
  // Turtle output is cached, so pan / zoom / resize only re-draws, never re-interprets
  private geometry: TurtleGeometry | undefined;
  private geometryKey: unknown[] = [];

  getGeometry = (): TurtleGeometry | undefined => {
    const { axiom, gfxProps, geometry } = this.props;
    if (geometry) return geometry;
    if (axiom === undefined) return undefined;
    const key = [axiom, gfxProps.length, gfxProps.angle, gfxProps.strokeWeight];
    if (!this.geometry || key.some((k, i) => k !== this.geometryKey[i])) {
      this.geometry = interpret2D(axiom, gfxProps.length, gfxProps.angle, gfxProps.strokeWeight);
      this.geometryKey = key;
    }
    return this.geometry;
  };

  drawCurrentAxiom = (p: p5) => {
    const g = this.getGeometry();
    if (!g) return;
    p.background(100, 0, 100);
    const colorCache = new Map<string, string>();
    const css = (c: TurtleColor) => {
      const k = c ? c.join(",") : "default";
      let v = colorCache.get(k);
      if (!v) {
        v = (c ? p.color(c[0], c[1], c[2]) : p.color(0, 0, 0)).toString();
        colorCache.set(k, v);
      }
      return v;
    };

    // Draw straight to the canvas: one path + one stroke() per color/weight run
    const ctx = (p as any).drawingContext as CanvasRenderingContext2D;
    ctx.save();
    ctx.lineCap = "butt";
    const d = g.segments;
    for (const run of g.runs) {
      ctx.strokeStyle = css(run.color);
      ctx.lineWidth = run.weight || 0.0001;
      ctx.beginPath();
      for (let s = run.start; s < run.end; s++) {
        const o = s * 4;
        ctx.moveTo(d[o], d[o + 1]);
        ctx.lineTo(d[o + 2], d[o + 3]);
      }
      ctx.stroke();
    }
    for (const e of g.ellipses2D) {
      ctx.strokeStyle = css(e.color);
      ctx.lineWidth = e.weight || 0.0001;
      ctx.beginPath();
      ctx.ellipse(e.x, e.y, Math.abs(e.d) / 2, Math.abs(e.d) / 2, 0, 0, Math.PI * 2);
      // after a #, circles are filled with that color
      if (e.color) { ctx.fillStyle = css(e.color); ctx.fill(); }
      ctx.stroke();
    }
    ctx.restore();
    p.noLoop();
  };
}
