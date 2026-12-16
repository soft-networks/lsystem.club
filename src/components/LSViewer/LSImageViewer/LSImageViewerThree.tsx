import React from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls";
import { Axiom } from "@bvk/lsystem";
import { GFXPropsComplete } from "../../../lib/utils";
import { interpret3D } from "./turtle";
import { GPUGeometry3D, GPUInstances, toViewGeometry3D, ViewGeometry } from "./gpu3d";

export interface LSImageViewerThreeProps {
  axiom: Axiom | undefined;
  gfxProps: GFXPropsComplete;
  /** Precomputed (by the worker); when set, axiom is not needed */
  geometry?: ViewGeometry;
}

// Unit shapes shared by every viewer: built once, never disposed
let unitShapes: { stem: any; disc: any; box: any } | undefined;
function getUnitShapes() {
  if (!unitShapes) {
    const stem = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
    stem.translate(0, 0.5, 0); // y from 0 to 1
    unitShapes = {
      stem,
      disc: new THREE.CircleGeometry(0.5, 12), // diameter 1, in the XY plane like p5's ellipse
      box: new THREE.BoxGeometry(1, 1, 1),
    };
  }
  return unitShapes;
}

/**
 * GPU-resident 3D viewer. Geometry is uploaded once per iteration as instanced meshes
 * (stems, flower discs, model boxes); orbiting only re-renders, it never re-sends vertices.
 * Renders on demand: on input, resize and new geometry. No animation loop.
 */
export default class LSImageViewerThree extends React.Component<LSImageViewerThreeProps> {
  containerRef = React.createRef<HTMLDivElement>();
  private renderer: any;
  private scene: any;
  private camera: any;
  private controls: any;
  private plant: any; // group mirrored in x to match the old p5 view
  private meshes: any[] = [];
  private materials: any[] = [];
  private shownGeometry: ViewGeometry | undefined;
  private localGeometry: { key: unknown[]; g: ViewGeometry } | undefined;
  private pendingFrame: number | undefined;
  private wheelActive = false;
  private contextLost = false;

  componentDidMount() {
    const el = this.containerRef.current;
    if (!el) return;
    const { width, height } = this.props.gfxProps;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(width, height);
    // Instance colors are p5's sRGB values: pass them straight through
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.setClearColor(0xffffff, 1); // the old 3D view cleared to white
    el.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.plant = new THREE.Group();
    this.plant.scale.x = -1;
    this.scene.add(this.plant);
    this.camera = new THREE.PerspectiveCamera(45, width / Math.max(1, height), 0.1, 1e6);

    const controls = new OrbitControls(this.camera, renderer.domElement);
    controls.enableZoom = false; // our own wheel handler, so the page can still scroll
    controls.enableDamping = false;
    controls.screenSpacePanning = true;
    controls.addEventListener("change", this.requestRender);
    this.controls = controls;

    const canvas = renderer.domElement as HTMLCanvasElement;
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("dblclick", this.resetView);
    canvas.addEventListener("contextmenu", this.onContextMenu);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);

    this.syncGeometry(true);
  }

  componentDidUpdate(prev: LSImageViewerThreeProps) {
    const { width, height } = this.props.gfxProps;
    if (this.renderer && (width !== prev.gfxProps.width || height !== prev.gfxProps.height)) {
      this.renderer.setSize(width, height);
      this.camera.aspect = width / Math.max(1, height);
      this.camera.updateProjectionMatrix();
      if (!prev.gfxProps.width || !prev.gfxProps.height) this.fitCamera(); // first real size
      this.requestRender();
    }
    this.syncGeometry(false);
  }

  componentWillUnmount() {
    if (this.pendingFrame !== undefined) cancelAnimationFrame(this.pendingFrame);
    const canvas = this.renderer?.domElement as HTMLCanvasElement | undefined;
    if (canvas) {
      canvas.removeEventListener("pointerdown", this.onPointerDown);
      canvas.removeEventListener("pointerleave", this.onPointerLeave);
      canvas.removeEventListener("wheel", this.onWheel);
      canvas.removeEventListener("dblclick", this.resetView);
      canvas.removeEventListener("contextmenu", this.onContextMenu);
      canvas.removeEventListener("webglcontextlost", this.onContextLost);
      canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    }
    this.clearMeshes();
    this.controls?.dispose();
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    canvas?.remove();
  }

  /** The geometry to show: the worker's, or computed here from the axiom */
  private currentGeometry(): ViewGeometry | undefined {
    const { geometry, axiom, gfxProps } = this.props;
    if (geometry) return geometry;
    if (!axiom) return undefined;
    const key = [axiom, gfxProps.length, gfxProps.angle, gfxProps.strokeWeight];
    if (!this.localGeometry || key.some((k, i) => k !== this.localGeometry!.key[i])) {
      this.localGeometry = { key, g: toViewGeometry3D(interpret3D(axiom, gfxProps.length, gfxProps.angle, gfxProps.strokeWeight)) };
    }
    return this.localGeometry.g;
  }

  private syncGeometry(first: boolean) {
    const g = this.currentGeometry();
    if (!this.renderer || g === this.shownGeometry) return;
    const hadGeometry = this.shownGeometry !== undefined;
    this.shownGeometry = g;
    this.clearMeshes();
    if (g && g.gpu) {
      this.buildMeshes(g.gpu);
      // Fit on first load; keep the user's camera while stepping through iterations
      if (first || !hadGeometry) this.fitCamera();
    }
    this.requestRender();
  }

  private buildMeshes(gpu: GPUGeometry3D) {
    const shapes = getUnitShapes();
    this.addInstanced(shapes.stem, gpu.stems, false);
    this.addInstanced(shapes.disc, gpu.discs, false);
    this.addInstanced(shapes.box, gpu.boxes, true);
  }

  private addInstanced(shape: any, inst: GPUInstances, wireframe: boolean) {
    if (inst.count === 0) return;
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, wireframe });
    const mesh = new THREE.InstancedMesh(shape, material, inst.count);
    mesh.instanceMatrix = new THREE.InstancedBufferAttribute(inst.matrices, 16);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(inst.colors, 3);
    mesh.frustumCulled = false; // bounds would need a pass over every instance
    this.plant.add(mesh);
    this.meshes.push(mesh);
    this.materials.push(material);
  }

  private clearMeshes() {
    for (const m of this.meshes) {
      this.plant?.remove(m);
      m.dispose(); // frees the instance buffers on the GPU (the shared unit shapes stay)
    }
    for (const m of this.materials) m.dispose();
    this.meshes = [];
    this.materials = [];
  }

  /** Frame the whole plant, seen from the front like the old view */
  fitCamera = () => {
    const g = this.shownGeometry?.gpu;
    if (!g || !this.camera) return;
    const [x0, y0, z0, x1, y1, z1] = g.bbox;
    const center = new THREE.Vector3(-(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); // x mirrored
    // Fit the front view of the box (tighter than a bounding sphere), with a small margin
    const halfW = Math.max(1e-3, (x1 - x0) / 2), halfH = Math.max(1e-3, (y1 - y0) / 2), halfD = (z1 - z0) / 2;
    const tanV = Math.tan((this.camera.fov * Math.PI) / 360);
    const tanH = tanV * (this.camera.aspect > 0 ? this.camera.aspect : 1);
    const dist = Math.max(halfH / tanV, halfW / tanH) * 1.1 + halfD;
    this.camera.near = Math.max(dist / 1000, 1e-3);
    this.camera.far = dist * 100;
    this.camera.position.set(center.x, center.y, center.z + dist);
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
    this.requestRender();
  };
  resetView = () => this.fitCamera();

  zoomBy = (factor: number) => {
    if (!this.camera) return;
    const t = this.controls.target;
    const offset = this.camera.position.clone().sub(t).multiplyScalar(factor);
    this.camera.position.copy(t).add(offset);
    this.controls.update();
    this.requestRender();
  };

  requestRender = () => {
    if (this.pendingFrame !== undefined || !this.renderer) return;
    this.pendingFrame = requestAnimationFrame(() => {
      this.pendingFrame = undefined;
      if (!this.contextLost) this.renderer.render(this.scene, this.camera);
    });
  };

  // Plain scroll zooms only once the canvas has been clicked, so example pages still scroll;
  // pinch (ctrl+wheel) zooms always.
  onPointerDown = () => { this.wheelActive = true; };
  onPointerLeave = () => { this.wheelActive = false; };
  onContextMenu = (e: MouseEvent) => e.preventDefault();
  onWheel = (e: WheelEvent) => {
    if (!this.wheelActive && !e.ctrlKey) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1;
    this.zoomBy(Math.exp(e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0015)));
  };
  onContextLost = (e: Event) => {
    e.preventDefault(); // allow restore
    this.contextLost = true;
  };
  onContextRestored = () => {
    this.contextLost = false;
    // three re-uploads buffers on the next render
    this.requestRender();
  };

  // Navigation for the viewer toolbar (LSViewerController renders the buttons)
  zoomIn = () => this.zoomBy(1 / 1.2);
  zoomOut = () => this.zoomBy(1.2);
  navigationHint = "drag to orbit · right- or shift-drag to pan · scroll to zoom · double-click to reset";

  render() {
    const { width, height } = this.props.gfxProps;
    return (
      <div style={{ position: "absolute" }}>
        <div ref={this.containerRef} style={{ width, height }} />
      </div>
    );
  }
}
