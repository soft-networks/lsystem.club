import React from "react";
import LSystem from "@bvk/lsystem";
import {GFXProps } from "../lib/utils";
import { LSEditor } from "./LSEditor/LSEditor";
import { LSViewer } from "./LSViewer";


/* LSEditor.ts
* This class is a combination of an LSCustomizer and an LSViewer
* It manages updates from the customizer, and mantains LS/GFXProps to pass into the viewer.
* */
interface LSEditorState {
  LSystem: LSystem | undefined,
  gfxProps?: GFXProps
  typing?: boolean
}
interface LSEditorProps {
  initCode?: string
  initGFXProps?: GFXProps
  saveToLocalStorage?: string
}
export default class LSEditAndView extends React.Component<LSEditorProps, LSEditorState> {
  viewerContainer : HTMLDivElement | null = null;
  state: LSEditorState = {
      LSystem: undefined,
      gfxProps: this.props.initGFXProps || {}
  }
  onLSIterated = (LS: LSystem) => {
      this.setState({ LSystem: LS })
  }
  onLSReset = (LS: LSystem) => {
      this.setState({ LSystem: LS });
  }
  onGFXPropsUpdated = (gfxProps: GFXProps) => {
      this.setState({gfxProps: gfxProps});
  }
  // On phones the keyboard covers the bottom of the page without resizing it, so size the editor
  // to the visible area (--visible-height) to keep the code and the symbol row above the keyboard.
  onVisibleResize = () => {
      const vv = window.visualViewport;
      if (!vv) return;
      document.documentElement.style.setProperty("--visible-height", `${vv.height}px`);
      window.scrollTo(0, 0);
  }
  componentDidMount() {
      this.onVisibleResize();
      window.visualViewport?.addEventListener("resize", this.onVisibleResize);
  }
  componentWillUnmount() {
      window.visualViewport?.removeEventListener("resize", this.onVisibleResize);
      document.documentElement.style.removeProperty("--visible-height");
  }
  onTypingChange = (typing: boolean) => {
      this.setState({typing});
  }
  render() {
      return (
        <div className={`side-by-side editor-layout ${this.state.typing ? "is-typing" : ""}`} style={{ height: "100%", maxHeight: "100%" }}>
          <LSEditor
            onLSReset={this.onLSReset}
            onLSIterated={this.onLSIterated}
            onGFXPropsUpdate={this.onGFXPropsUpdated}
            initCode={this.props.initCode}
            initGFXProps={this.props.initGFXProps}
            key={this.props.initCode || "default-editor"}
            saveToLocalStorage={this.props.saveToLocalStorage}
            className="border-right"
            onTypingChange={this.onTypingChange}
          />
          <div className="editor-viewer">
          {this.state.LSystem ? (
            <LSViewer
              key="image-viewer"
              lSystem={this.state.LSystem}
              gfxProps={this.state.gfxProps}
              autoResize
              style={{flex: "0 1", flexBasis: "100%", position: "relative"}} 
              className="hide-overflow white-bg"
            />
          ) : (
            <div>No-LSystem yet</div>
          )}
          </div>
        </div>
      );
    }
}

