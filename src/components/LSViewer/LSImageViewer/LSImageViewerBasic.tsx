import React from "react"
import {  GFXPropsComplete, P5CanvasType } from "../../../lib/utils";
import {Axiom} from "@bvk/lsystem"
import p5 from "p5";
import { TurtleGeometry } from "./turtle";

//Props should control all the things coming into the viewer
export interface LSImageViewerBasicProps {
  axiom: Axiom | undefined,
  gfxProps: GFXPropsComplete,
  /** Turtle output already computed (e.g. by the worker). When set, axiom is not needed. */
  geometry?: TurtleGeometry
}

//State should control anything needed for the panning + zooming 
export interface LSImageViewerBasicState {
  localScale: number,
  localCenter: number[] 
}


export default class LSImageViewerBasic< S extends LSImageViewerBasicState = LSImageViewerBasicState> extends React.Component<LSImageViewerBasicProps,S> {

  p5Context: p5 | undefined
  containerRef = React.createRef<HTMLDivElement>();
  canvasType : P5CanvasType = "p2d"
  canvasID : string = "P5-BASIC-CANVAS" 

  constructor(props: LSImageViewerBasicProps) {
    super(props);
    //TODO: When to bind
    this.state = {
      localScale: fitScale(props.gfxProps),
      localCenter: props.gfxProps.center
    } as S
  }
  componentDidMount() {
    const el = this.containerRef.current;
    if (el) {
      new p5(this.sketch, el);
      el.addEventListener("pointerdown", this.onPointerDown);
      el.addEventListener("pointermove", this.onPointerMove);
      el.addEventListener("pointerup", this.onPointerUp);
      el.addEventListener("pointercancel", this.onPointerUp);
      el.addEventListener("pointerleave", this.onPointerLeave);
      el.addEventListener("wheel", this.onWheel, { passive: false });
      el.addEventListener("dblclick", this.resetView);
      el.addEventListener("contextmenu", this.onContextMenu);
    }
  }
  componentWillUnmount() {
    const el = this.containerRef.current;
    if (el) {
      el.removeEventListener("pointerdown", this.onPointerDown);
      el.removeEventListener("pointermove", this.onPointerMove);
      el.removeEventListener("pointerup", this.onPointerUp);
      el.removeEventListener("pointercancel", this.onPointerUp);
      el.removeEventListener("pointerleave", this.onPointerLeave);
      el.removeEventListener("wheel", this.onWheel);
      el.removeEventListener("dblclick", this.resetView);
      el.removeEventListener("contextmenu", this.onContextMenu);
    }
    if (this.pendingFrame !== undefined) cancelAnimationFrame(this.pendingFrame);
    this.p5Context?.remove();
  }

  // ---- Mouse / trackpad navigation ----
  // drag = pan (2D) or orbit (3D, see LSImageViewer3D.onDrag); shift/right/middle-drag = pan;
  // pinch or ctrl+scroll = zoom anywhere; plain scroll zooms once you've clicked the canvas
  // (so example pages still scroll normally); double-click = reset view.
  private drag: { x: number; y: number; pan: boolean } | undefined;
  private wheelActive = false;
  onPointerDown = (e: PointerEvent) => {
    if ((e.target as HTMLElement).tagName !== "CANVAS") return;
    this.wheelActive = true;
    this.drag = { x: e.clientX, y: e.clientY, pan: e.shiftKey || e.button === 1 || e.button === 2 };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  onPointerMove = (e: PointerEvent) => {
    if (!this.drag) return;
    const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
    this.drag.x = e.clientX; this.drag.y = e.clientY;
    if (this.drag.pan) this.panByPixels(dx, dy);
    else this.onDrag(dx, dy);
  };
  onPointerUp = (e: PointerEvent) => {
    this.drag = undefined;
  };
  onPointerLeave = () => {
    if (!this.drag) this.wheelActive = false;
  };
  onContextMenu = (e: MouseEvent) => e.preventDefault();
  onWheel = (e: WheelEvent) => {
    if (!this.wheelActive && !e.ctrlKey) return; // let the page scroll
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1; // lines vs pixels
    const factor = Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0015));
    this.setState({ localScale: this.state.localScale * factor });
  };
  /** Plain drag. 2D pans; 3D overrides this to orbit. */
  onDrag = (dx: number, dy: number) => {
    this.panByPixels(dx, dy);
  };
  panByPixels = (dx: number, dy: number) => {
    const p = this.p5Context;
    if (!p) return;
    const s = this.state.localScale;
    const c = this.state.localCenter;
    this.setState({ localCenter: [c[0] + dx / (s * p.width), c[1] + dy / (s * p.height)] });
  };
  resetView = () => {
    this.setState({ localScale: fitScale(this.props.gfxProps), localCenter: this.props.gfxProps.center });
  };
  componentDidUpdate(prevProps: LSImageViewerBasicProps) {
    if (this.props.gfxProps.center !== prevProps.gfxProps.center) {
      this.setState({localCenter: this.props.gfxProps.center})
    }
    if (this.props.gfxProps.width !== prevProps.gfxProps.width || this.props.gfxProps.height !== prevProps.gfxProps.height ) {
      if (this.p5Context) {
        this.p5Context.resizeCanvas(this.props.gfxProps.width, this.props.gfxProps.height);
        this.setState({ localScale: fitScale(this.props.gfxProps)})
      } else {
        console.log("⛔️⛔️⛔️⛔️ tried resizing canvas but p5 context doesnt exist yet")
      }
    }
    this.redraw();
  }

  defaultSetup = (p: p5) => {
    console.log("🦋🦋🦋🦋🦋🦋🦋🦋 creating canvas", this.props.gfxProps);
    let cnv = p.createCanvas(this.props.gfxProps.width, this.props.gfxProps.height, this.canvasType);
    cnv.id(this.canvasID);
    p.angleMode(p.DEGREES);
    p.colorMode(p.HSB);
    p.noLoop();
    p.textFont("monospace ", 12);
    p.strokeCap("butt")
  
  }
  preload = (p: p5) => {
    //Do nothing in the base case
  }
  private pendingFrame: number | undefined;
  /** Coalesce redraws to at most one per animation frame (drags fire many updates) */
  redraw = () => {
    if (this.pendingFrame !== undefined) return;
    this.pendingFrame = requestAnimationFrame(() => {
      this.pendingFrame = undefined;
      this.redrawNow();
    });
  }
  redrawNow = () => {
    if (this.p5Context !== undefined) {
      this.p5Context.clear();
      this.p5Context.background(this.props.gfxProps.backgroundColor);
      this.drawCurrentGraphic(this.p5Context);
      this.p5Context?.noLoop();
    } else {
      console.log("Couldnt redraw");
      console.log(this.p5Context);
    }
  }
  moveToCanvasCenter = (p: p5) => {
    if (!p) return
    p.translate(p.width / 2, p.height / 2);
  }
  scaleToZoomLevel = (p: p5) => {
    if (!p) return;
    p.scale(this.state.localScale);
  }
  rotateToUp = (p : p5) => {
    if (p) p.rotate(-90);
  }
  drawCurrentGraphic = (p:p5) => {
    p.push();
    this.moveToCanvasCenter(p);
    this.scaleToZoomLevel(p);
    p.translate(this.state.localCenter[0] * p.width, this.state.localCenter[1] * p.height);
    this.rotateToUp(p);
    this.drawCurrentAxiom(p);
    p.pop();
  }
  drawCurrentAxiom = (p: p5) => {
    p.fill(Math.random() * 100 , 100 , 100);
    p.ellipse(0,0,100,100);
  }
  startIterationAnimation = () => {
    //TODO
  }
  sketch = (p: p5) => {
 
    p.setup = () => {
      console.log("💖💖💖💖 RUNNING SETUP NOW FOR P5")
      this.defaultSetup(p);
      this.preload(p);
      this.p5Context = p;
      this.redrawNow();
    };
    p.draw = () => {

    }
  };
  handleZoom = (zoomAmount: number) => {
    if (zoomAmount && zoomAmount !== 0) {
      let scale = this.state.localScale;
      scale = scale + zoomAmount * scale;
      this.setState({localScale: scale})
    }
  }
  handlePan = (panX: number, panY: number) => {
    let center = this.state.localCenter;
    center = [center[0] + panX, center[1] + panY];
    this.setState({localCenter: center})
  }
  // Shown by the viewer toolbar's "?" (LSViewerController)
  navigationHint = "drag to pan · scroll to zoom · double-click to reset";
  render() {
    return (
      <div style={{ position: "absolute" }}>
        <div ref={this.containerRef} />
      </div>
    );
  }
}

// Drawings are made for a 600px square. Scale to the box's shorter side so the whole drawing fits
// when the box is wider than it is tall (the drawing strip above the code on a phone).
function fitScale(gfxProps: { width: number; height: number }) {
  return Math.min(gfxProps.width, gfxProps.height) / 600;
}
