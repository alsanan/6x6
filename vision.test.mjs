import assert from 'node:assert/strict';
import { encodeText } from './codec.js';
import { readCode } from './vision.js';

const SHADES = [255, 170, 85, 0]; // grisos dels quatre nivells
const TEXT_HOLA = (() => { const p = new Uint8Array(5); p.set(new TextEncoder().encode('hola')); return p.reduce((n, b) => n * 256 + b, 0); })();

const { grid } = encodeText('hola');

// Escena en coordenades normalitzades del requadre exterior (marc inclòs).
function scene(u, v) {
  if (u < 0 || u > 1 || v < 0 || v > 1) return 235; // fons clar
  if (u < 0.1 || u > 0.9 || v < 0.1 || v > 0.9) return 0; // marc negre
  if (u < 0.2 || u > 0.8 || v < 0.2 || v > 0.8) return 255; // marge blanc
  const c = Math.floor((u - 0.2) * 10);
  const r = Math.floor((v - 0.2) * 10);
  return SHADES[grid[r][c]];
}

// Inversa d'una matriu 3×3 donada com a 9 valors (per files).
function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det,
    -(b * i - c * h) / det,
    (b * f - c * e) / det,
    B / det,
    (a * i - c * g) / det,
    -(a * f - c * d) / det,
    C / det,
    -(a * h - b * g) / det,
    (a * e - b * d) / det,
  ];
}

// Pinta la imatge aplicant la inversa de la homografia a cada píxel.
function render(H, width = 320, height = 240) {
  const data = new Uint8ClampedArray(width * height * 4);
  const Hinv = invert3(H);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const w = Hinv[6] * px + Hinv[7] * py + Hinv[8];
      const u = (Hinv[0] * px + Hinv[1] * py + Hinv[2]) / w;
      const v = (Hinv[3] * px + Hinv[4] * py + Hinv[5]) / w;
      const shade = scene(u, v);
      const j = (y * width + x) * 4;
      data[j] = data[j + 1] = data[j + 2] = shade;
      data[j + 3] = 255;
    }
  }
  return { data, width, height };
}

function multiply3(a, b) {
  const out = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      for (let k = 0; k < 3; k++) out[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
    }
  }
  return out;
}

// 1. Homografia directa (lleugerament en perspectiva).
const H = [190, 20, 50, 10, 170, 40, 0.25, 0.1, 1];
let result = readCode(render(H));
assert.equal(result.ok, true, result.reason);
assert.equal(result.number, TEXT_HOLA);

// 2. El mateix codi girat 90° a la imatge: l'orientació l'ha de resoldre el detector.
const R = [0, -1, 1, 1, 0, 0, 0, 0, 1];
result = readCode(render(multiply3(H, R)));
assert.equal(result.ok, true, result.reason);
assert.equal(result.number, TEXT_HOLA);
assert.notEqual(result.rotations, 0);

// 3. Una altra perspectiva, més allargada.
const H2 = [240, 10, 30, 5, 190, 20, 0.35, 0.05, 1];
result = readCode(render(H2));
assert.equal(result.ok, true, result.reason);
assert.equal(result.number, TEXT_HOLA);

// 4. Una imatge sense codi no ha de donar res.
const blank = { data: new Uint8ClampedArray(640 * 480 * 4).fill(200), width: 640, height: 480 };
result = readCode(blank);
assert.equal(result.ok, false);

// 5. El cas de la foto: una carcassa fosca gran (el mòbil) envolta una pantalla
//    clara on hi ha el codi. El detector no s'ha de quedar amb el marc del mòbil.
function renderScreen() {
  const width = 400;
  const height = 300;
  const data = new Uint8ClampedArray(width * height * 4);
  const Hs = [150, 5, 120, 3, 140, 80, 0.15, 0.05, 1];
  const Hinv = invert3(Hs);
  const screen = [60, 40, 340, 260];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let shade = 25; // carcassa fosca
      if (x >= screen[0] && x <= screen[2] && y >= screen[1] && y <= screen[3]) {
        shade = 235; // pantalla encesa
        const px = x + 0.5;
        const py = y + 0.5;
        const w = Hinv[6] * px + Hinv[7] * py + Hinv[8];
        const u = (Hinv[0] * px + Hinv[1] * py + Hinv[2]) / w;
        const v = (Hinv[3] * px + Hinv[4] * py + Hinv[5]) / w;
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) shade = scene(u, v);
      }
      const j = (y * width + x) * 4;
      data[j] = data[j + 1] = data[j + 2] = shade;
      data[j + 3] = 255;
    }
  }
  return { data, width, height };
}

result = readCode(renderScreen());
assert.equal(result.ok, true, result.reason);
assert.equal(result.number, TEXT_HOLA);

// 6. El cas de prova.jpg: fons fosc pertot arreu, on el marc negre es fon amb el que
//    l'envolta. Només es pot detectar per l'anella blanca del marge interior.
const sceneDark = (u, v) => (u < 0 || u > 1 || v < 0 || v > 1 ? 30 : scene(u, v));
function renderDark(H) {
  const width = 320;
  const height = 240;
  const data = new Uint8ClampedArray(width * height * 4);
  const Hinv = invert3(H);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const w = Hinv[6] * px + Hinv[7] * py + Hinv[8];
      const u = (Hinv[0] * px + Hinv[1] * py + Hinv[2]) / w;
      const v = (Hinv[3] * px + Hinv[4] * py + Hinv[5]) / w;
      const j = (y * width + x) * 4;
      data[j] = data[j + 1] = data[j + 2] = sceneDark(u, v);
      data[j + 3] = 255;
    }
  }
  return { data, width, height };
}

result = readCode(renderDark(H));
assert.equal(result.ok, true, result.reason);
assert.equal(result.number, TEXT_HOLA);

// 7. Il·luminació molt desigual: la llum baixa del 100% a l'esquerra fins al 35%
//    a la dreta. Amb llindars absoluts el gris clar de la dreta es confondria
//    amb un gris fosc; amb la classificació relativa (blanc/negre locals) no.
function renderGradient(H) {
  const width = 320;
  const height = 240;
  const data = new Uint8ClampedArray(width * height * 4);
  const Hinv = invert3(H);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const w = Hinv[6] * px + Hinv[7] * py + Hinv[8];
      const u = (Hinv[0] * px + Hinv[1] * py + Hinv[2]) / w;
      const v = (Hinv[3] * px + Hinv[4] * py + Hinv[5]) / w;
      const shade = scene(u, v) * (1 - 0.65 * (x / width));
      const j = (y * width + x) * 4;
      data[j] = data[j + 1] = data[j + 2] = shade;
      data[j + 3] = 255;
    }
  }
  return { data, width, height };
}

result = readCode(renderGradient(H));
assert.equal(result.ok, true, result.reason);
assert.equal(result.number, TEXT_HOLA);

console.log('Visio correcte.');
