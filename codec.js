// Codi 6×6 (versió 2): codi de color de 4 nivells (2 bits per cel·la) amb Reed-Solomon.
//
// Disposició de la graella (6×6, files i columnes de 0 a 5):
//
//   · Centre 2×2: els quatre nivells (blanc, gris clar, gris fosc, negre) en ordre
//     de lectura. Calibra els colors i, com que el patró és únic per a cada
//     rotació de 90°, també dona l'orientació.
//   · Les 32 cel·les restants són 16 símbols de 4 bits en ordre de lectura:
//     11 símbols de dades (44 bits), 4 de paritat i 1 de CRC-4.
//
// Cada símbol ocupa dues cel·les: la primera porta els 2 bits alts.
// Reed-Solomon (15, 11) sobre GF(16) amb el polinomi primitiu x⁴ + x + 1 i les
// arrels α¹…α⁴ corregeix fins a 2 símbols mal llegits. El CRC-4 (x⁴ + x + 1)
// sobre els 15 símbols detecta les correccions errònies del Reed-Solomon.

export const SIZE = 6;

// Nivells de 0 (blanc) a 3 (negre), equiespaiats per maximitzar la distància mínima.
export const LEVELS = ['#ffffff', '#aaaaaa', '#555555', '#000000'];
export const LEVEL_NAMES = ['blanc', 'gris clar', 'gris fosc', 'negre'];

export const DATA_SYMBOLS = 11;
export const PARITY_SYMBOLS = 4;
export const TOTAL_SYMBOLS = 16;
export const DATA_BITS = DATA_SYMBOLS * 4;
export const MAX_NUMBER = 2 ** DATA_BITS - 1;

// --- Aritmètica de GF(16) ---

const EXP = new Uint8Array(30);
const LOG = new Uint8Array(16);
{
  let x = 1;
  for (let i = 0; i < 15; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x10) x ^= 0x13; // x⁴ = x + 1
  }
  for (let i = 15; i < 30; i++) EXP[i] = EXP[i - 15];
}

export const gfMul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

export const gfDiv = (a, b) => (a === 0 ? 0 : EXP[(LOG[a] + 15 - LOG[b]) % 15]);

export const gfPow = (i) => EXP[((i % 15) + 15) % 15];

function evalPoly(coefs, x) {
  let y = 0;
  for (const c of coefs) y = gfMul(y, x) ^ c;
  return y;
}

function generatorPoly(nsym) {
  let g = [1];
  for (let i = 1; i <= nsym; i++) {
    const root = gfPow(i);
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= gfMul(g[j], root);
    }
    g = next;
  }
  return g;
}

// Codificació sistemàtica: paritat = resta de dades·x^nsym entre el polinomi generador.
export function rsEncode(data, nsym = PARITY_SYMBOLS) {
  const g = generatorPoly(nsym);
  const rem = new Array(nsym).fill(0);
  for (const d of data) {
    const factor = d ^ rem[0];
    rem.shift();
    rem.push(0);
    if (factor) for (let i = 0; i < nsym; i++) rem[i] ^= gfMul(g[i + 1], factor);
  }
  return rem;
}

// Síndromes S_j = C(α^j), j = 1…nsym. Si són tots zero, la paraula és vàlida.
export function rsSyndromes(codeword, nsym = PARITY_SYMBOLS) {
  const out = [];
  for (let i = 1; i <= nsym; i++) out.push(evalPoly(codeword, gfPow(i)));
  return out;
}

// Correcció d'errors per cerca directa de patrons d'1 o 2 símbols.
// Amb n = 15 això és barat i cada correcció es valida amb els quatre síndromes.
export function rsDecode(received, nsym = PARITY_SYMBOLS) {
  const n = received.length;
  const synd = rsSyndromes(received, nsym);
  if (synd.every((s) => s === 0)) return { codeword: received.slice(), errors: [], ok: true };

  const X = (i) => gfPow(n - 1 - i); // α elevat a la potència del símbol a la posició i
  const valid = (codeword) => rsSyndromes(codeword, nsym).every((s) => s === 0);

  // Un error: S₁ = e·X.
  for (let i = 0; i < n; i++) {
    const e = gfDiv(synd[0], X(i));
    if (e === 0) continue;
    const trial = received.slice();
    trial[i] ^= e;
    if (valid(trial)) return { codeword: trial, errors: [i], ok: true };
  }

  // Dos errors: resolem e_i·X_i + e_j·X_j = S₁ i e_i·X_i² + e_j·X_j² = S₂.
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const xi = X(i);
      const xj = X(j);
      const det = gfMul(xi, gfMul(xj, xj)) ^ gfMul(xj, gfMul(xi, xi));
      if (det === 0) continue;
      const [s1, s2] = synd;
      const ei = gfDiv(gfMul(s1, gfMul(xj, xj)) ^ gfMul(s2, xj), det);
      const ej = gfDiv(gfMul(xi, s2) ^ gfMul(gfMul(xi, xi), s1), det);
      const trial = received.slice();
      trial[i] ^= ei;
      trial[j] ^= ej;
      if (valid(trial)) return { codeword: trial, errors: [i, j], ok: true };
    }
  }

  return { codeword: received.slice(), errors: [], ok: false };
}

// --- CRC-4 (polinomi x⁴ + x + 1) ---

export function crc4(symbols) {
  let crc = 0;
  for (const s of symbols) {
    for (let bit = 3; bit >= 0; bit--) {
      const top = (crc >> 3) & 1;
      crc = ((crc << 1) | ((s >> bit) & 1)) & 0x0f;
      if (top) crc ^= 0x13;
    }
  }
  return crc;
}

// --- Disposició ---

// [fila, columna, nivell]: el centre 2×2 en ordre de lectura.
export const CALIBRATION = [[2, 2, 0], [2, 3, 1], [3, 2, 2], [3, 3, 3]];
export const CENTER_CELLS = CALIBRATION.map(([r, c]) => [r, c]);
export const CENTER_PATTERN = CALIBRATION.map(([, , level]) => level);

const FIXED = new Set(CENTER_CELLS.map(([r, c]) => r * SIZE + c));

// Les 32 cel·les de símbols en ordre de lectura: dades, paritat i CRC.
export const CODE_CELLS = [];
for (let r = 0; r < SIZE; r++) {
  for (let c = 0; c < SIZE; c++) {
    if (!FIXED.has(r * SIZE + c)) CODE_CELLS.push([r, c]);
  }
}

export const DATA_CELLS = CODE_CELLS.slice(0, DATA_SYMBOLS * 2);
export const PARITY_CELLS = CODE_CELLS.slice(DATA_SYMBOLS * 2, (DATA_SYMBOLS + PARITY_SYMBOLS) * 2);
export const CRC_CELLS = CODE_CELLS.slice((DATA_SYMBOLS + PARITY_SYMBOLS) * 2);

// --- Codificació i descodificació de la graella ---

export function numberToSymbols(value) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_NUMBER) {
    throw new RangeError(`El número ha d'estar entre 0 i ${MAX_NUMBER}.`);
  }
  const symbols = new Array(DATA_SYMBOLS);
  let n = value;
  for (let i = DATA_SYMBOLS - 1; i >= 0; i--) {
    symbols[i] = n % 16;
    n = Math.floor(n / 16);
  }
  return symbols;
}

export const symbolsToNumber = (symbols) => symbols.reduce((n, s) => n * 16 + s, 0);

export function encodeNumber(value) {
  const data = numberToSymbols(value);
  const parity = rsEncode(data);
  const crc = crc4([...data, ...parity]);
  const symbols = [...data, ...parity, crc];

  const grid = Array.from({ length: SIZE }, () => new Array(SIZE).fill(0));
  for (const [r, c, level] of CALIBRATION) grid[r][c] = level;
  symbols.forEach((symbol, s) => {
    const [r1, c1] = CODE_CELLS[2 * s];
    const [r2, c2] = CODE_CELLS[2 * s + 1];
    grid[r1][c1] = symbol >> 2;
    grid[r2][c2] = symbol & 0x03;
  });

  return { grid, data, parity, crc, symbols };
}

// Compatibilitat amb el mode text (fins a 5 bytes): és un número de 40 bits.
export function encodeText(text) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 5) {
    throw new RangeError(`El text ocupa ${bytes.length} bytes i el format només n'admet 5.`);
  }
  const padded = new Uint8Array(5);
  padded.set(bytes);
  return encodeNumber(padded.reduce((n, b) => n * 256 + b, 0));
}

export function rotateCW(grid) {
  const n = grid.length;
  return grid.map((row, r) => row.map((_, c) => grid[n - 1 - c][r]));
}

function centerScore(grid) {
  return CENTER_CELLS.reduce((score, [r, c], i) => score - Math.abs(grid[r][c] - CENTER_PATTERN[i]), 0);
}

export function symbolsFromGrid(grid) {
  const symbols = [];
  for (let s = 0; s < TOTAL_SYMBOLS; s++) {
    const [r1, c1] = CODE_CELLS[2 * s];
    const [r2, c2] = CODE_CELLS[2 * s + 1];
    symbols.push((grid[r1][c1] << 2) | grid[r2][c2]);
  }
  return symbols;
}

// Prova les quatre orientacions començant per la que encaixa millor amb el centre
// i accepta la primera que passa Reed-Solomon i CRC.
export function decodeGrid(grid) {
  const candidates = [];
  let g = grid.map((row) => row.slice());
  for (let k = 0; k < 4; k++) {
    candidates.push({ grid: g, rotations: k, score: centerScore(g) });
    g = rotateCW(g);
  }
  candidates.sort((a, b) => b.score - a.score);

  // Si el centre encaixa exactament, només val eixa orientació: provar-ne d'altres
  // multiplicaria els falsos positius (una rotació equivocada pot passar RS+CRC per sort).
  const tries = candidates[0].score === 0 ? [candidates[0]] : candidates;

  let fallback = null;
  for (const candidate of tries) {
    const symbols = symbolsFromGrid(candidate.grid);
    const rs = rsDecode(symbols.slice(0, DATA_SYMBOLS + PARITY_SYMBOLS));
    const crcOk = crc4(rs.codeword) === symbols[TOTAL_SYMBOLS - 1];
    const data = rs.codeword.slice(0, DATA_SYMBOLS);

    const warnings = [];
    if (candidate.score < 0) warnings.push('centre de calibratge inesperat');
    if (rs.ok && !crcOk) warnings.push('CRC incorrecte');

    const result = {
      ok: rs.ok && crcOk,
      rotations: candidate.rotations,
      errors: rs.errors,
      warnings,
      number: symbolsToNumber(data),
      data,
      parity: rs.codeword.slice(DATA_SYMBOLS),
      crc: symbols[TOTAL_SYMBOLS - 1],
      oriented: candidate.grid,
    };
    if (result.ok) return result;
    if (!fallback) fallback = result;
  }
  return fallback;
}
