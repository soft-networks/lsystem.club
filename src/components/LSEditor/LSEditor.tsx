import LSystem, { parseAxiom, parseProduction } from "@bvk/lsystem";
import React, { useCallback, useState } from "react";
import { useEffect } from "react";
import {
  completeGfxProps,
  createFave,
  encodeParams,
  GFXProps,
  GFXPropsComplete,
  LSError,
  LSStatus,
} from "../../lib/utils";
import { LSRun, releaseLS, startLSRun } from "../../lib/worker";
import LSConsole from "./LSStatusConsole";
import LSCodeEditor from "./LSCodeEditor";
import { GFXPropsCustomizer } from "./LSGFXEditor";
import { useRef } from "react";
import { lineIsComment, splitLines } from "./codeSyntax";
import copy from "copy-to-clipboard";
import {useHotkeys} from "react-hotkeys-hook"

interface LSEditorProps {
  onLSReset(LS: LSystem): void;
  onLSIterated(LS: LSystem): void;
  onGFXPropsUpdate(gfxProps: GFXProps): void;
  initCode?: string;
  initGFXProps?: GFXProps;
  saveToLocalStorage?: string;
  className?: string;
  onTypingChange?(typing: boolean): void;
}

type MobileTab = "code" | "controls" | "console";
const mobileTabs: MobileTab[] = ["code", "controls", "console"];
// Characters that are hard to reach on a phone keyboard
const symbolKeys = ["[", "]", "(", ")", "+", "-", ":", "{", "}"];

// Type into whatever text field has focus (the code editor), keeping the browser's undo history
const insertAtCursor = (text: string) => {
  if (!document.execCommand("insertText", false, text)) {
    const el = document.activeElement as HTMLTextAreaElement | null;
    if (el && typeof el.selectionStart === "number") el.setRangeText(text, el.selectionStart, el.selectionEnd, "end");
  }
};

const defaultCode =
  "* Simple Spiral \n\n* Axiom: Start with A A\nA\n\n* Production: A becomes: F (forward), + (turn), A (repeat)\nA:F+A";

export const LSEditor: React.FunctionComponent<LSEditorProps> = ({
  onLSReset,
  onGFXPropsUpdate,
  initCode,
  initGFXProps,
  saveToLocalStorage,
  className,
  onTypingChange,
}) => {
  // Phones only: which of code / controls / console is showing, and whether the code is being typed in
  const [mobileTab, setMobileTab] = useState<MobileTab>("code");
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    onTypingChange?.(typing);
  }, [typing, onTypingChange]);
  const [lSystem, setLSystem] = useState<LSystem>();
  const [status, setStatus] = useState<LSStatus>();
  const [gfxProps, setGFXProps] = useState<GFXPropsComplete>(completeGfxProps(initGFXProps));
  const firstRun = useRef<boolean>(true);
  const isMounted = useRef<boolean>(false);
  const initializeCode = (): string => {
    if (initCode !== undefined) return initCode;
    if (saveToLocalStorage !== undefined) {
      let storedVal = localStorage.getItem(saveToLocalStorage);
      if (storedVal !== undefined && storedVal !== "") {
        return storedVal as string;
      }
    }
    return defaultCode;
  };
  const [currentCode, setCurrentCode] = useState<string>(initializeCode);
  const lSystemNeedsReset = useRef<boolean>(true);
  const gfxPropsNeedsReset = useRef<boolean>(true);
  useHotkeys("ctrl+Enter, command+Enter", () => {runLS()});

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (lSystem) onLSReset(lSystem);
  }, [lSystem, onLSReset]);

  //TODO: Move line login into refresh function to optimize

  useEffect(() => {
    if (saveToLocalStorage && currentCode !== undefined) {
      //console.log("Local storage key exists setting", currentCode);
      localStorage.setItem(saveToLocalStorage, currentCode);
    }
  }, [currentCode, saveToLocalStorage]);

  // Each run gets its own worker. A newer run cancels one still in flight (so long runs at high
  // iterations don't queue up), and only the latest run's result is ever shown.
  const currentRun = useRef<LSRun>();
  const createLSystem = useCallback(
    (lsProps) => {
      currentRun.current?.cancel();
      const startedAt = performance.now();
      setStatus({ state: "compiling" });

      const run = startLSRun(lsProps);
      currentRun.current = run;
      const timeoutTime = 120000;
      const timeout = setTimeout(() => {
        if (currentRun.current !== run) return;
        run.cancel();
        setStatus({
          state: "error",
          errors: [{ lineNum: "global", error: new Error(`Timed out in ${timeoutTime / 1000} seconds - try again with fewer iterations`) }],
        });
      }, timeoutTime);
      run.promise
        .then((updatedLS) => {
          if (!isMounted.current || currentRun.current !== run) {
            releaseLS(updatedLS); // superseded
            return;
          }
          const timeTaken = Math.round(performance.now() - startedAt);
          setLSystem(updatedLS);
          setStatus({ state: "compiled", message: `in ${timeTaken} milliseconds` });
        })
        .catch((e) => {
          if (currentRun.current !== run) return; // cancelled by a newer run
          console.log(e);
          setStatus({ state: "error", errors: [{ lineNum: "global", error: e as Error }] });
        })
        .finally(() => clearTimeout(timeout));
    },
    [setStatus]
  );

  // Free the worker behind an L-system once a newer one replaces it, and on unmount
  useEffect(() => {
    return () => {
      if (lSystem) releaseLS(lSystem);
    };
  }, [lSystem]);
  useEffect(() => () => currentRun.current?.cancel(), []);

  const updateCurrentGFXProps = useCallback(
    (gfxPropUpdate: GFXProps) => {
      setGFXProps((prevProps) => {
        if (gfxPropUpdate.iterations !== undefined && gfxPropUpdate.iterations !== prevProps.iterations) {
          lSystemNeedsReset.current = true;
        } 
        gfxPropsNeedsReset.current = true;
        return { ...prevProps, ...gfxPropUpdate };
      });
    },
    [setGFXProps]
  );

  const parseLinesAndCreateLSystem = useCallback(() => {
    let lines = splitLines(currentCode);

    const relevantLinesWithNumbers : {l: string, n: number}[] = [];
    lines.forEach((line, lineNum) => {
      if (!lineIsComment(line) && line && line.trim() !== "") {
        relevantLinesWithNumbers.push({l: line, n: lineNum});
      }
    })

    const currentLines = relevantLinesWithNumbers;
    if (currentLines.length < 1) {
      console.log(currentLines);
      const noAxiomError = new Error("An LSystem needs at least one axiom");
      setStatus({ state: "error", errors: [{lineNum: 0, error: noAxiomError}] });
    } else {
      let errors: LSError[] = [];
      let status = "ready";
      let axiomLine = currentLines[0];
      try {
        parseAxiom(axiomLine.l);
      } catch (e) {
        status = "error";
        errors.push({lineNum: axiomLine.n, error: e as Error});
      }
      let productionLines = currentLines.slice(1);
      productionLines.forEach((productionLine, i) => {
        try {
          parseProduction(productionLine.l);
        } catch (e) {
          status = "error";
          errors.push({lineNum: productionLine.n, error: e as Error});
        }
      });
      if (status === "error") {
        setStatus({ state: status, errors: errors });
      } else {
        // @ts-ignore: Ignoring let error.
        setStatus({ state: "ready" });
        createLSystem({ axiom: axiomLine.l, productions: productionLines.map((p) => p.l), iterations: gfxProps.iterations });
      }
    }
  }, [createLSystem, currentCode, gfxProps.iterations]);

  const runLS = useCallback((auto = false) => {
    if (!gfxPropsNeedsReset.current && !lSystemNeedsReset.current) {
      if (auto) return; // live re-run with nothing changed
      //The user has clicked RUN but nothing needs re-parsing, so just re-draw.
      onGFXPropsUpdate(gfxProps)
      setStatus({state: "redrawing"});
    } 
    if (lSystemNeedsReset.current) {
      // console.log("recreating LS");
      parseLinesAndCreateLSystem();
      lSystemNeedsReset.current = false;
    } 
    if (gfxPropsNeedsReset.current) {
      onGFXPropsUpdate(gfxProps);
      gfxPropsNeedsReset.current = false;
    }
    

  }, [gfxProps, onGFXPropsUpdate, parseLinesAndCreateLSystem]);

  const updateCurrentCode = useCallback(
    (newCode: string) => {
      setCurrentCode(newCode);
      lSystemNeedsReset.current = true;
      if (firstRun.current) {
        firstRun.current = false;
        runLS();
      }
    },
    [setCurrentCode, runLS]
  );

  // Live re-run: shortly after the code or a gfx control stops changing, run again.
  // Parse errors only show in the console; the last good drawing stays up.
  const latestRunLS = useRef(runLS);
  latestRunLS.current = runLS;
  useEffect(() => {
    const t = setTimeout(() => latestRunLS.current(true), 300);
    return () => clearTimeout(t);
  }, [currentCode, gfxProps]);

  const copyCurrentCode = useCallback(() => {
    let copyString = window.location.origin + "/edit" + encodeParams(currentCode, gfxProps);
    //console.log("COPYING CURRENT CODE AND GFXPROPS to " + copyString, currentCode, gfxProps);
    copy(copyString);
    alert("Copied");
  }, [currentCode, gfxProps]);

  const saveCurrentCodeLocally = useCallback(() => {
    const currentFavoriteString = localStorage.getItem("favorites");
    const currentFavorites = currentFavoriteString ? JSON.parse(currentFavoriteString) : {};
    currentFavorites[Date.now() + ""] = createFave(currentCode, gfxProps);
    localStorage.setItem("favorites", JSON.stringify(currentFavorites));
  }, [currentCode, gfxProps]);

  return (
    <div className={`stack no-gap ls-editor mobile-tab-${mobileTab} ${typing ? "is-typing" : ""} ${className}`}>
      <div className="horizontal-stack small edit-surface toolbar border-bottom editor-actions">
        <div className="clickable" onClick={() => runLS()}>
          grow now<div className="gray subtext padded:left:smallest hide-on-mobile">(⌘+⏎)</div>
        </div>
        <div className="clickable" onClick={() => copyCurrentCode()}>
          share link
        </div>
        <div className="clickable" onClick={() => saveCurrentCodeLocally()}>
          save to favorites
        </div>
      </div>
      <div className="horizontal-stack no-gap edit-surface toolbar border-bottom editor-tabs" role="tablist">
        {mobileTabs.map((tab) => (
          <div
            key={tab}
            role="tab"
            aria-selected={mobileTab === tab}
            className={`clickable ${mobileTab === tab ? "active" : ""}`}
            onClick={() => setMobileTab(tab)}
          >
            {tab}
            {tab === "console" && status?.state === "error" && <span className="red padded:left:smallest">•</span>}
          </div>
        ))}
      </div>
      <div
        style={{ flex: 2 }}
        className="edit-surface-light-tone border-bottom:light editor-panel editor-panel-code"
        onFocus={() => setTyping(true)}
        onBlur={() => setTyping(false)}
      >
      <LSCodeEditor
        style={{ width: "100%", overflow: "visible"}}
        initialCode={currentCode}
        onCodeWasEdited={updateCurrentCode}
        className="code-text code-line-offset"
        errorList={status?.errors}
      />
      </div>
      <div className="horizontal-stack no-gap edit-surface toolbar border-top symbol-row">
        {symbolKeys.map((k) => (
          <div key={k} className="clickable code-text" onMouseDown={(e) => e.preventDefault()} onClick={() => insertAtCursor(k)}>
            {k}
          </div>
        ))}
        <div className="clickable" onMouseDown={(e) => e.preventDefault()} onClick={() => runLS()}>
          grow
        </div>
      </div>
      <GFXPropsCustomizer
        gfxProps={completeGfxProps(initGFXProps)}
        GFXPropsUpdated={updateCurrentGFXProps}
        className="edit-surface-light-tone border-bottom grid gfx-controls editor-panel editor-panel-controls"
      />
      <LSConsole status={status} className={"edit-surface-gray-tone padded console-height code-text editor-panel editor-panel-console"} />
    </div>
  );
};
