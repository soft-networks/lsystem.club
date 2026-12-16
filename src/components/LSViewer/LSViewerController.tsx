import React, { CSSProperties, useCallback, useMemo, useRef, useState } from "react";
import LSystem from "@bvk/lsystem";
import { completeGfxProps, GFXProps, renderTypes } from "../../lib/utils";
import LSImageViewer2D from "./LSImageViewer/LSImageViewer2D";
import LSImageViewerThree from "./LSImageViewer/LSImageViewerThree";
import { useEffect } from "react";
import { LSTextViewer } from ".";
import ReactDropdown from "react-dropdown";
import RangeSlider from "../ui/RangeSlider";
import { useHotkeys } from "react-hotkeys-hook";
import useMeasure from "react-use-measure";
import { dataSourceFor } from "../../lib/worker";
import { ViewGeometry } from "./LSImageViewer/gpu3d";

interface LSViewerControllerProps {
  lSystem: LSystem;
  gfxProps?: GFXProps;
  autoResize?: boolean;
  className?: string
  style?: CSSProperties
  hideControls?: boolean
}

const viewerTypeDropdownOptions: { value: renderTypes; label: string }[] = [
  { value: "auto", label: "Image: Auto" },
  { value: "2d", label: "Image: 2D" },
  { value: "3d", label: "Image: 3D" },
  { value: "text", label: "Text" },
];

/**
 * Component to manage viewing an LSystem as an image.
 * The iterations come from dataSourceFor(lSystem): for an L-system built with createLSInWorker the letters stay in
 * the worker, and only the shown iteration's turtle geometry (or text) is sent over. An L-system built on the main
 * thread is iterated and interpreted on the main thread.
 * @param props
 * @returns
 */
const LSViewerController: React.FunctionComponent<LSViewerControllerProps> = (props) => {
  //State to  update renderers
  const [viewerType, setViewerType] = useState<renderTypes>(extractViewerTypeFromProps(props.gfxProps));
  const [currentGeometry, setCurrentGeometry] = useState<ViewGeometry>();
  const [allIterationsText, setAllIterationsText] = useState<string[]>();
  const [currentIteration, setCurrentIteration] = useState<number>(props.lSystem.iterations);
  const [currentGFXProps, setCurrentGFXProps] = useState<GFXProps>(props.gfxProps || {});
  // The shown image viewer, for the toolbar's zoom / reset / help
  const viewerRef = useRef<ViewerNavigation | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  useHotkeys("ctrl+/, command+/", () => { currentlyAnimating.current ? stopIterationAnimation() : startIterationAnimation(); return false});

  //State to update animations
  const currentlyAnimating = useRef<boolean>(false);
  const activeInterval = useRef<NodeJS.Timeout>();
  const [measureRef, bounds] = useMeasure({debounce: 200})

  //Trigger re-render if the gxfProps, current axiom, or viewer type change
  const currentContainerSize = useMemo(() => {
    if (props.autoResize) {
      return {width: bounds.width, height: bounds.height}
    } else {
      return {}
    }
  }, [props.autoResize, bounds.width, bounds.height])
  const dataSource = useMemo(() => dataSourceFor(props.lSystem), [props.lSystem]);
  const resolvedViewerType: renderTypes = viewerType === "auto" ? getAutoViewerType(props.lSystem) : viewerType;
  const completeProps = useMemo(() => completeGfxProps(currentGFXProps), [currentGFXProps]);

  const getViewer = useCallback(() => {
    if (resolvedViewerType === "text") {
      return allIterationsText ? LSTextViewer(allIterationsText) : null;
    }
    if (currentGeometry) {
      const viewerProps = {
        gfxProps: completeGfxProps({ ...currentGFXProps, ...currentContainerSize }),
        axiom: undefined,
        geometry: currentGeometry,
        ref: (v: ViewerNavigation | null) => { viewerRef.current = v; },
      };
      if (currentGeometry.dim === 3) return <LSImageViewerThree {...viewerProps} key="controller-viewer-3d" />;
      return <LSImageViewer2D {...viewerProps} key="controller-viewer-2d" />;
    }
  }, [currentGeometry, allIterationsText, currentGFXProps, currentContainerSize, resolvedViewerType]);

  //When the lsystem changes, cancel any anim timers and reset the current iteration
  useEffect(() => {
    if (activeInterval.current) clearTimeout(activeInterval.current);
    setCurrentIteration(props.lSystem.iterations);
  }, [props.lSystem, props.lSystem.iterations]);

  //Fetch what the current view needs for the current iteration. Only the latest request wins.
  const requestNum = useRef(0);
  const { length, angle, strokeWeight } = completeProps;
  useEffect(() => {
    const req = ++requestNum.current;
    const iteration = Math.min(currentIteration, props.lSystem.iterations);
    if (resolvedViewerType === "text") {
      dataSource.getAllIterationsAsString().then((t) => {
        if (req === requestNum.current) setAllIterationsText(t);
      });
      return;
    }
    const dim = resolvedViewerType === "3d" ? 3 : 2;
    dataSource
      .getGeometry(iteration, dim, length, angle, strokeWeight)
      .then((g) => {
        if (req !== requestNum.current) return;
        setCurrentGeometry(g);
      })
      .catch((e) => console.log("Could not get geometry", e));
  }, [dataSource, currentIteration, resolvedViewerType, length, angle, strokeWeight, props.lSystem.iterations]);

  //If ls or gfx props change, viewer type may change
  useEffect(() => {
    if (props.gfxProps) {
      const newViewerType = extractViewerTypeFromProps(props.gfxProps);
      setViewerType(newViewerType);
      setCurrentGFXProps(props.gfxProps);
    }
  }, [props.gfxProps]);

  //Helper functions for animations
  const stopIterationAnimation = () => {
    console.log("Anim stop", currentIteration);
    currentlyAnimating.current = false;
  };
  const startIterationAnimation = () => {
    console.log("Anim start");
    currentlyAnimating.current = true;
    setCurrentIteration(0);
  };
  //Animation is just powered by changes to currentIteration.
  //The currentIteration changes itself every x seconds.
  //STOP IF:  the LS changes the iters set to the stopping point OR forced stop
  useEffect(() => {
    if (currentIteration === props.lSystem.iterations || currentlyAnimating.current === false) {
      stopIterationAnimation();
    } else {
      activeInterval.current = setTimeout(
        () => setCurrentIteration(currentIteration + 1),
        props.gfxProps?.animationWaitTime || completeGfxProps(undefined).animationWaitTime
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIteration]);



  return (
    <div className="stack no-gap">
      {!props.hideControls && (
        <div className="toolbar horizontal-stack small edit-surface border-bottom visible-overflow" style={{ whiteSpace: "nowrap" }}>
          <div>
            <ReactDropdown
              options={viewerTypeDropdownOptions}
              value={viewerType}
              onChange={(opt) => setViewerType(opt.value as renderTypes)}
              arrowClosed={<span>▾</span>}
              arrowOpen={<span>▾</span>}
              controlClassName={"horizontal-stack smaller clickable"}
              menuClassName={"border floating padded edit-surface-light-tone clickable stack"}
            />
          </div>
          <div className="horizontal-stack padded:right ">
            Iteration
            <span style={{ width: "2.2ch", textAlign: "right", display: "inline-block" }}> {currentIteration} </span>
            <div style={{ width: "10ch" }}>
              <RangeSlider
                min={0}
                max={props.lSystem.iterations}
                onChange={(n: number) => {
                  stopIterationAnimation();
                  setCurrentIteration(n);
                }}
                currentValue={currentIteration}
              />
            </div>
          </div>
          <div
            onClick={() => (currentlyAnimating.current ? stopIterationAnimation() : startIterationAnimation())}
            className="clickable minwidth"
          >
            {currentlyAnimating.current ? "stop" : "animate"}{" "}
            <div className="gray subtext padded:left:smallest">(⌘+/)</div>
          </div>
          {resolvedViewerType !== "text" && (
            <div className="horizontal-stack">
              <span>zoom:</span>
              <div className="clickable" onClick={() => viewerRef.current?.zoomIn()}>+</div>
              <div className="clickable" onClick={() => viewerRef.current?.zoomOut()}>-</div>
              <div className="clickable" onClick={() => viewerRef.current?.resetView()}>reset</div>
            </div>
          )}
          {resolvedViewerType !== "text" && (
            <div style={{ position: "relative" }}>
              <div
                className="clickable minwidth"
                title={viewerRef.current?.navigationHint}
                onClick={() => setShowHelp(!showHelp)}
              >
                ?
              </div>
              {showHelp && (
                <div
                  className="floating padded border edit-surface-light-tone gray subtext"
                  style={{ position: "absolute", top: "100%", right: 0, zIndex: 3, width: "22ch", whiteSpace: "normal" }}
                  onClick={() => setShowHelp(false)}
                >
                  {viewerRef.current?.navigationHint}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <div ref={measureRef} className={props.className} style={props.style}>
        {getViewer()}
      </div>
    </div>
  );
};

export default LSViewerController;

/** What the toolbar needs from the 2D and 3D image viewers */
interface ViewerNavigation {
  zoomIn(): void;
  zoomOut(): void;
  resetView(): void;
  navigationHint: string;
}

// Helper functions to automatically choose character
function charIs3D(l: string) {
  let is3D = l == "&" || l == "^" || l == "/" || l == "\\";
  return is3D;
}
function extractViewerTypeFromProps(gfxProps?: GFXProps): renderTypes {
  if (gfxProps && gfxProps.renderType && !gfxProps.renderType.includes("auto")) {
    if (gfxProps.renderType.includes("text")) return "text";
    if (gfxProps.renderType.includes("2d")) return "2d";
    if (gfxProps.renderType.includes("3d")) return "3d";
  }
  return "auto";
}

function getAutoViewerType(lSystem: LSystem): renderTypes {
  for (let i = 0; i < lSystem.axiom.length; i++) {
    if (charIs3D(lSystem.axiom[i].symbol)) {
      return "3d";
    }
  }
  for (let i = 0; i < lSystem.productions.length; i++) {
    let p = lSystem.productions[i];
    let successors = Array.isArray(p.successor) ? p.successor : [p.successor];
    for (let j = 0; j < successors.length; j++) {
      let s = successors[j];
      for (let k = 0; k < s.letters.length; k++) {
        if (charIs3D(s.letters[k].symbol)) {
          return "3d";
        }
      }
    }
  }
  return "2d";
}
