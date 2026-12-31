// Detecció i lectura d'un codi 6×6 en imatges.
// Funcions pures sobre píxels, sense DOM, per poder-les provar amb Bun.
//
// Pipeline: escala de grisos → llindar d'Otsu → components foscos →
// tria del marc negre (anell buit i quadrat) → cantonades → homografia →
// mostreig de les 36 cel·les → calibratge amb el centre 2×2 → descodificació.
//
// Supòsits del prototip: el codi es veu prou sencer i el fons no és fosc
// (si el marc negre es toca amb el fons, no es pot aïllar).

import { CALIBRATION, SIZE, decodeGrid } from './codec.js?v=3';

// Mòduls que ocupa tot el conjunt: 6 de codi + 1 de marge + 1 de marc a cada costat.
export const FRAME_MODULES = SIZE + 4;

export function toGray({ data, width, height }) {
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    const j = i * 4;
    gray[i] = (data[j] * 299 + data[j + 1] * 587 + data[j + 2] * 114) / 1000;
  }
  return gray;
}

export function otsuThreshold(gray) {
  const hist = new Uint32Array(256);
  for (const v of gray) hist[v]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let threshold = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

export function darkMask(gray, threshold) {
  const mask = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) mask[i] = gray[i] <= threshold ? 1 : 0;
  return mask;
}

export function brightMask(gray, threshold) {
  const mask = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) mask[i] = gray[i] > threshold ? 1 : 0;
  return mask;
}

// Components connexes de píxels foscos (4-veïns), amb àrea mínima.
export function findComponents(mask, width, height, minArea = 40) {
  const labels = new Int32Array(width * height).fill(-1);
  const components = [];
  const stack = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start] !== -1) continue;
    const id = components.length;
    const pixels = [];
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    labels[start] = id;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop();
      pixels.push(p);
      const x = p % width;
      const y = (p / width) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && mask[p - 1] && labels[p - 1] === -1) {
        labels[p - 1] = id;
        stack.push(p - 1);
      }
      if (x + 1 < width && mask[p + 1] && labels[p + 1] === -1) {
        labels[p + 1] = id;
        stack.push(p + 1);
      }
      if (y > 0 && mask[p - width] && labels[p - width] === -1) {
        labels[p - width] = id;
        stack.push(p - width);
      }
      if (y + 1 < height && mask[p + width] && labels[p + width] === -1) {
        labels[p + width] = id;
        stack.push(p + width);
      }
    }
    if (pixels.length >= minArea) components.push({ pixels, minX, minY, maxX, maxY });
  }
  return components;
}

// El marc és un anell: ocupa força espai al voltant però és buit al mig. L'anella
// blanca del marge, en canvi, inclou les cel·les blanques interiors i omple més.
// Hi pot haver diversos anells (el marc del mòbil, la pantalla…): es proven tots.
export function frameCandidates(components, { minFill = 0.1, maxFill = 0.8 } = {}) {
  return components
    .filter((comp) => {
      const w = comp.maxX - comp.minX + 1;
      const h = comp.maxY - comp.minY + 1;
      const aspect = w / h;
      if (Math.min(w, h) < 20 || aspect < 0.5 || aspect > 2) return false;
      const fill = comp.pixels.length / (w * h);
      return fill >= minFill && fill <= maxFill;
    })
    .sort((a, b) => b.pixels.length - a.pixels.length);
}

// Una cantonada del marc per quadrant, la més llunyana del centre de l'anell.
export function frameCorners(comp, width) {
  let sx = 0;
  let sy = 0;
  for (const p of comp.pixels) {
    sx += p % width;
    sy += (p / width) | 0;
  }
  const cx = sx / comp.pixels.length;
  const cy = sy / comp.pixels.length;
  const best = Array.from({ length: 4 }, () => null);
  const dist = [0, 0, 0, 0];
  for (const p of comp.pixels) {
    const dx = (p % width) - cx;
    const dy = ((p / width) | 0) - cy;
    const q = dx >= 0 ? (dy >= 0 ? 0 : 3) : dy >= 0 ? 1 : 2;
    const d = dx * dx + dy * dy;
    if (d > dist[q]) {
      dist[q] = d;
      best[q] = [p % width, (p / width) | 0];
    }
  }
  return best.filter(Boolean);
}

// Ordre cíclic consistent (en sentit horari a la imatge): així mai no hi ha mirall,
// i les rotacions les resol després l'àncora de les cantonades del codi.
export function orderCorners(points) {
  const cx = points.reduce((s, p) => s + p[0], 0) / points.length;
  const cy = points.reduce((s, p) => s + p[1], 0) / points.length;
  return points
    .slice()
    .sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
}

// Homografia H (3×3, h33 = 1) que porta cada src[i] a dst[i].
export function homography(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = src[i];
    const [x, y] = dst[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }
  const h = solve(A, b);
  return h && [...h, 1];
}

function solve(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const f = M[row][col] / M[col][col];
      for (let k = col; k <= n; k++) M[row][k] -= f * M[col][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

function averageAround(gray, width, height, x, y) {
  let sum = 0;
  let count = 0;
  const x0 = Math.round(x);
  const y0 = Math.round(y);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const px = x0 + dx;
      const py = y0 + dy;
      if (px >= 0 && px < width && py >= 0 && py < height) {
        sum += gray[py * width + px];
        count++;
      }
    }
  }
  return count ? sum / count : 0;
}

function nearest(gray, width, height, x, y) {
  const px = Math.min(width - 1, Math.max(0, Math.round(x)));
  const py = Math.min(height - 1, Math.max(0, Math.round(y)));
  return gray[py * width + px];
}

// Punts de mostreig dins de cada cel·la, en mòduls: centre i quatre desplaçaments.
const SAMPLES = [
  [0, 0],
  [-0.2, 0],
  [0.2, 0],
  [0, -0.2],
  [0, 0.2],
];

// Luminància de cada cel·la (mediana dels punts de mostreig, per resistir valors
// estranys). H porta el quadrat de referència a [0,1]²: el marc exterior
// (offset 2, span 10 mòduls) o el marge blanc (offset 1, span 8).
export function sampleGrid(gray, width, height, H, offset = 2, span = FRAME_MODULES) {
  return Array.from({ length: SIZE }, (_, r) =>
    Array.from({ length: SIZE }, (_, c) => {
      const samples = [];
      for (const [du, dv] of SAMPLES) {
        const u = (offset + c + 0.5 + du) / span;
        const v = (offset + r + 0.5 + dv) / span;
        const w = H[6] * u + H[7] * v + 1;
        const x = (H[0] * u + H[1] * v + H[2]) / w;
        const y = (H[3] * u + H[4] * v + H[5]) / w;
        samples.push(nearest(gray, width, height, x, y));
      }
      samples.sort((a, b) => a - b);
      return samples[Math.floor(samples.length / 2)];
    }),
  );
}

// Pla de luminància (valor ≈ a·u + b·v + c) ajustat per mínims quadrats sobre un
// anell a distància t del requadre unitat: serveix de referència de blanc o de negre
// amb la llum real de cada zona de la imatge.
export function fitRingPlane(gray, width, height, H, t) {
  const points = [];
  const steps = 12;
  const s = 1 - 2 * t;
  for (let k = 0; k < steps; k++) {
    const q = t + s * ((k + 0.5) / steps);
    for (const [u, v] of [
      [t, q],
      [1 - t, q],
      [q, t],
      [q, 1 - t],
    ]) {
      const w = H[6] * u + H[7] * v + 1;
      const x = (H[0] * u + H[1] * v + H[2]) / w;
      const y = (H[3] * u + H[4] * v + H[5]) / w;
      points.push([u, v, averageAround(gray, width, height, x, y)]);
    }
  }
  let su = 0;
  let sv = 0;
  let sval = 0;
  let suu = 0;
  let svv = 0;
  let suv = 0;
  let suval = 0;
  let svval = 0;
  for (const [u, v, value] of points) {
    su += u;
    sv += v;
    sval += value;
    suu += u * u;
    svv += v * v;
    suv += u * v;
    suval += u * value;
    svval += v * value;
  }
  const coef = solve(
    [
      [suu, suv, su],
      [suv, svv, sv],
      [su, sv, points.length],
    ],
    [suval, svval, sval],
  );
  return coef && { a: coef[0], b: coef[1], c: coef[2] };
}

export const planeAt = (plane, u, v) => plane.a * u + plane.b * v + plane.c;

// Normalitza cada cel·la entre el negre i el blanc locals: 1 = blanc, 0 = negre.
// Així la classificació és relativa i no depèn del color «pur» ni de la llum.
export function normalizedValues(values, white, black, offset, span) {
  const out = Array.from({ length: SIZE }, () => new Array(SIZE).fill(null));
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const u = (offset + c + 0.5) / span;
      const v = (offset + r + 0.5) / span;
      const high = planeAt(white, u, v);
      const low = planeAt(black, u, v);
      const range = high - low;
      if (range >= 25) out[r][c] = (values[r][c] - low) / range;
    }
  }
  return out;
}

// Assigna cada cel·la al nivell més probable per distància: els quatre prototips
// són els valors normalitzats del centre 2×2, ordenats de més clar a més fosc
// (nivell 0 = blanc … nivell 3 = negre), o els ideals si no es distingeixen.
export function classifyNormalized(values) {
  const cal = CALIBRATION.map(([r, c]) => values[r][c]).sort((a, b) => b - a);
  const distinct = cal.every((v, i) => i === 0 || cal[i - 1] - v > 0.04);
  const prototypes = distinct ? cal : [1, 2 / 3, 1 / 3, 0];
  return values.map((row) =>
    row.map((v) => {
      let best = 0;
      let bestDistance = Infinity;
      prototypes.forEach((p, i) => {
        const d = Math.abs(v - p);
        if (d < bestDistance) {
          bestDistance = d;
          best = i;
        }
      });
      return best;
    }),
  );
}

// Brillantor de l'anell a la distància t del requadre unitat. Amb t = 0.15 és el
// marge blanc del codi; amb t negatiu, la zona just a fora (el marc, que és fosc).
export function marginBrightness(gray, width, height, H, t = 0.15) {
  let sum = 0;
  let count = 0;
  const steps = 16;
  const s = 1 - 2 * t;
  for (let k = 0; k < steps; k++) {
    const q = t + s * (k / steps);
    for (const [u, v] of [
      [t, q],
      [1 - t, q],
      [q, t],
      [q, 1 - t],
    ]) {
      const w = H[6] * u + H[7] * v + 1;
      const x = (H[0] * u + H[1] * v + H[2]) / w;
      const y = (H[3] * u + H[4] * v + H[5]) / w;
      sum += averageAround(gray, width, height, x, y);
      count++;
    }
  }
  return sum / count;
}

// El centre 2×2 té els quatre nivells coneguts: serveixen de referència de grisos.
// Com que la graella pot arribar girada, els valors es poden permutar: s'ordenen.
export function classify(values) {
  const cal = CALIBRATION.map(([r, c]) => values[r][c]).sort((a, b) => a - b);
  const distinct = cal.every((v, i) => i === 0 || v - cal[i - 1] > 8);
  let thresholds;
  if (distinct) {
    thresholds = [1, 2, 3].map((i) => (cal[i - 1] + cal[i]) / 2);
  } else {
    const flat = values.flat();
    const min = Math.min(...flat);
    const max = Math.max(...flat);
    thresholds = [0.25, 0.5, 0.75].map((t) => min + (max - min) * t);
  }
  // El nivell 0 és blanc i el 3 negre: com més fosc, més alt és el nivell.
  return values.map((row) => row.map((v) => thresholds.filter((t) => t > v).length));
}

const UNIT = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

export function readCode(image, { maxCandidates = 8 } = {}) {
  const { width, height } = image;
  const gray = toGray(image);
  const threshold = otsuThreshold(gray);
  const minArea = Math.max(30, (width * height) / 4000);

  // Dues vies de detecció: l'anella negra del marc (fons clar) o l'anella blanca
  // del marge (fons fosc, on el marc es fon amb el que l'envolta).
  // whiteAt/blackAt: on cau el marge blanc i el marc negre en coordenades del requadre.
  const paths = [
    { mask: darkMask(gray, threshold), offset: 2, span: FRAME_MODULES, whiteAt: 0.15, blackAt: 0.05, minFill: 0.1, maxFill: 0.8 },
    { mask: brightMask(gray, threshold), offset: 1, span: SIZE + 2, whiteAt: 0.0625, blackAt: -0.0625, minFill: 0.2, maxFill: 0.95 },
  ];

  // El Reed-Solomon sol no n'hi ha prou per acceptar: una graella mal mostrejada pot
  // caure a prop d'una paraula de codi vàlida per casualitat. Es prefereix el candidat
  // que, a més de descodificar, té l'estructura coherent (cantonades i calibratge).
  const attempts = [];
  for (const { mask, offset, span, whiteAt, blackAt, minFill, maxFill } of paths) {
    const components = findComponents(mask, width, height, minArea);
    for (const comp of frameCandidates(components, { minFill, maxFill }).slice(0, maxCandidates)) {
      const side = Math.min(comp.maxX - comp.minX, comp.maxY - comp.minY) + 1;
      if (side / span < 2) continue;

      const corners = orderCorners(frameCorners(comp, width));
      if (corners.length !== 4) continue;

      const H = homography(UNIT, corners);
      if (!H) continue;

      const values = sampleGrid(gray, width, height, H, offset, span);
      // Classificació relativa: blanc i negre de referència ajustats a cada zona.
      const white = fitRingPlane(gray, width, height, H, whiteAt);
      const black = fitRingPlane(gray, width, height, H, blackAt);
      const normalized = white && black ? normalizedValues(values, white, black, offset, span) : null;
      const usable = normalized && normalized.every((row) => row.every((v) => v !== null));
      const grid = usable ? classifyNormalized(normalized) : classify(values);
      const decoded = decodeGrid(grid);
      // Puntuació del candidat: l'anell blanc ha de ser clar i el negre, fosc.
      const margin =
        marginBrightness(gray, width, height, H, whiteAt) - marginBrightness(gray, width, height, H, blackAt);

      const result = {
        ok: decoded.ok,
        reason: decoded.ok ? null : 'decode',
        corners,
        values,
        grid,
        oriented: decoded.oriented,
        errors: decoded.errors,
        number: decoded.number,
        rotations: decoded.rotations,
        warnings: decoded.warnings,
        margin,
      };
      if (decoded.ok && decoded.warnings.length === 0) return result;
      attempts.push(result);
    }
  }

  const firstOk = attempts.find((a) => a.ok);
  if (firstOk) return firstOk;
  attempts.sort((a, b) => b.margin - a.margin);
  return attempts[0] ?? { ok: false, reason: 'no-frame' };
}
