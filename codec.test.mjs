import assert from 'node:assert/strict';
import {
  CALIBRATION,
  CODE_CELLS,
  CRC_CELLS,
  DATA_CELLS,
  MAX_NUMBER,
  PARITY_CELLS,
  decodeGrid,
  encodeNumber,
  encodeText,
  rotateCW,
  rsDecode,
  rsSyndromes,
} from './codec.js';

const textNumber = (text) => {
  const padded = new Uint8Array(5);
  padded.set(new TextEncoder().encode(text));
  return padded.reduce((n, b) => n * 256 + b, 0);
};

// 1. Disposició: 36 cel·les = 4 de calibratge + 32 de símbols (11 de dades + 4 de paritat + 1 de CRC).
assert.equal(CODE_CELLS.length, 32);
assert.equal(DATA_CELLS.length, 22);
assert.equal(PARITY_CELLS.length, 8);
assert.equal(CRC_CELLS.length, 2);

// 2. Anada i tornada per a missatges de mides vàries.
for (const text of ['', 'a', 'hola', 'à', 'ABCDE']) {
  const { grid } = encodeText(text);
  const decoded = decodeGrid(grid);
  assert.equal(decoded.ok, true, text);
  assert.equal(decoded.rotations, 0, text);
  assert.equal(decoded.number, textNumber(text), text);
  assert.deepEqual(decoded.warnings, [], text);
}

// 3. El centre porta els quatre nivells i el patró és únic per a cada rotació.
{
  const { grid } = encodeText('hola');
  assert.deepEqual(CALIBRATION.map(([r, c]) => grid[r][c]), [0, 1, 2, 3]);
  const patterns = new Set();
  let g = grid;
  for (let k = 0; k < 4; k++) {
    patterns.add(CALIBRATION.map(([r, c]) => g[r][c]).join(''));
    g = rotateCW(g);
  }
  assert.equal(patterns.size, 4);
}

// 4. Massa llarg.
assert.throws(() => encodeText('123456'), RangeError);

// 5. Codis numèrics: anada i tornada amb els extrems i valors intermedis.
for (const number of [0, 1, 42, 2 ** 20 + 7, MAX_NUMBER]) {
  const { grid } = encodeNumber(number);
  const decoded = decodeGrid(grid);
  assert.equal(decoded.ok, true, String(number));
  assert.equal(decoded.number, number);
}
assert.throws(() => encodeNumber(-1), RangeError);
assert.throws(() => encodeNumber(MAX_NUMBER + 1), RangeError);
assert.throws(() => encodeNumber(1.5), RangeError);

// 6. Els síndromes de la paraula codificada són nuls.
const { data, parity, grid } = encodeNumber(714988429976);
const base = [...data, ...parity];
assert.deepEqual(rsSyndromes(base), [0, 0, 0, 0]);

// 7. Correcció d'un error de símbol.
for (let i = 0; i < base.length; i++) {
  for (let e = 1; e < 16; e++) {
    const bad = base.slice();
    bad[i] ^= e;
    const res = rsDecode(bad);
    assert.equal(res.ok, true);
    assert.deepEqual(res.codeword, base);
  }
}

// 8. Correcció de dos errors de símbol.
for (let i = 0; i < base.length; i++) {
  for (let j = i + 1; j < base.length; j++) {
    for (let ei = 1; ei < 16; ei += 5) {
      for (let ej = 1; ej < 16; ej += 5) {
        const bad = base.slice();
        bad[i] ^= ei;
        bad[j] ^= ej;
        const res = rsDecode(bad);
        assert.equal(res.ok, true);
        assert.deepEqual(res.codeword, base);
      }
    }
  }
}

// 9. Tres errors no s'han de «corregir» cap a la paraula original.
for (let k = 0; k < 200; k++) {
  const bad = base.slice();
  const positions = new Set();
  while (positions.size < 3) positions.add(Math.floor(Math.random() * base.length));
  for (const p of positions) bad[p] ^= 1 + Math.floor(Math.random() * 15);
  const res = rsDecode(bad);
  assert.ok(!(res.ok && res.codeword.every((v, i) => v === base[i])));
}

// 10. Orientació: qualsevol rotació es descodifica.
let rotated = grid;
for (let k = 1; k < 4; k++) {
  rotated = rotateCW(rotated);
  const decoded = decodeGrid(rotated);
  assert.equal(decoded.number, 714988429976);
  assert.equal(decoded.rotations, (4 - k) % 4);
}

// 11. Correcció dins de la graella: malmetre dues cel·les de dades.
{
  const { grid: messed } = encodeNumber(714988429976);
  const [r1, c1] = DATA_CELLS[0];
  const [r2, c2] = DATA_CELLS[7];
  messed[r1][c1] = (messed[r1][c1] + 1) % 4;
  messed[r2][c2] = (messed[r2][c2] + 2) % 4;
  const decoded = decodeGrid(messed);
  assert.equal(decoded.ok, true);
  assert.equal(decoded.number, 714988429976);
}

// 12. Un CRC malmès invalida la lectura.
{
  const { grid: messed } = encodeNumber(714988429976);
  const [r, c] = CRC_CELLS[0];
  messed[r][c] = (messed[r][c] + 1) % 4;
  assert.equal(decodeGrid(messed).ok, false);
}

console.log('Tot correcte.');
