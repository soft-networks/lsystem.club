import p5 from "p5";
import { ParamsValue } from "@bvk/lsystem";

// Read the nth param as a number, or undefined if it's missing / not a number.
const numParam = (params: ParamsValue | undefined, i: number): number | undefined => {
  if (!params || params[i] === undefined) return undefined;
  const n = parseFloat(params[i] as string);
  return isNaN(n) ? undefined : n;
}

// E or E(size): circle of the given size (default length when no size given).
// It uses whatever color the last # set (outline only if # hasn't been used).
const drawCircle = (p: p5, l: number, params: ParamsValue | undefined) => {
  const size = numParam(params, 0) ?? l;
  p.ellipse(0, 0, size, size);
}

// #(hue, sat, bright): set the color for everything drawn after it
// (lines and circle fills). sat and bright default to 100.
// A plain # with no params resets to black lines and unfilled circles.
// Like line width, the color is undone by ].
const setColor = (p: p5, params: ParamsValue | undefined) => {
  const h = numParam(params, 0);
  if (h === undefined) {
    p.stroke(0, 0, 0);
    p.noFill();
    return;
  }
  const s = numParam(params, 1) ?? 100;
  const b = numParam(params, 2) ?? 100;
  p.stroke(h, s, b);
  p.fill(h, s, b);
}

export const draw2DChar = (p : p5, char: string, l: number, a: number, params: ParamsValue | undefined) => {
  if (!p) return;
  switch (char) {
    case "F":
      p.line(0, 0, l, 0);
      p.translate(l, 0);
      break;
    case "f":
      p.translate(l, 0);
      break;
    case "+":
      p.rotate(a);
      break;
    case "-":
      p.rotate(-a);
      break;
    case "[":
      p.push()
      break;
    case "]":
      p.pop();
      break;
    case "E":
      drawCircle(p, l, params);
      break;
    case "!":
      p.strokeWeight(l)
      break;
    case "~":
      p.rotate(Math.random() * a);
      break;
    case "#":
      setColor(p, params);
      break;
    default:
      //console.log(char + " isn't turtle command");
      break;
  }
}

export const draw3DChar = (p: p5, char: string, l: number, a: number, params: ParamsValue | undefined) => {
  if (!p) return
  switch (char) {
    case "F":
      p.line(0, 0, 0, l);
      p.translate(0, l);
      break;
    case "f":
      p.translate(0, l);
      break;
    case "[":
      p.push();
      break;
    case "]":
      p.pop();
      break;
    //Here: Yaw is around Z axis, giving you +/- on the YX plane 
    //What that means, is a 2d curve will be drawn on the YX plane  
    case "+":
      p.rotateZ(a);
      break;
    case "-":
      p.rotateZ(-a);
      break;
    //PITCH is around X axis, giving you &/^ (pitch down/up) 
    //So pitching up down gives you rotation "up/down" w.r.t to up axis 
    case "&":
      p.rotateX(a);
      break;
    case "^":
      p.rotateX(-a)
      break;
    //ROLL is around Y axis, gives you a roll around itself
    //Without any PITCH, Roll is meaningless for a line (just rolls around itself)
    case '\'':
      p.rotateY(a);
      break;
    case '/':
      p.rotateY(-a);
      break;
    case "E":
      drawCircle(p, l, params);
      break;
    case "!":
      p.strokeWeight(l)
      break;
    case "~":
      p.rotateX(Math.random() * a);
      p.rotateY(Math.random() * a);
      p.rotateZ(Math.random() * a);
      break;
    case "#":
      setColor(p, params);
      break;
    case "M":
      draw3DModel(p, params)
      break;
    default:
      //console.log(char + " isn't turtle command");
      break;
    }
  }

const draw3DModel = (p:p5, params: ParamsValue | undefined) => {
  let scaleValue = params && params[0] ? parseFloat(params[0] as string) : 0.1;
  p.push();
  //p.specularMaterial(255);
  p.scale(scaleValue);
  p.box(100);
  p.pop();
}