import { LEVELS, SIZE, decodeGrid, encodeNumber } from './codec.js?v=3';

const urlInput = document.querySelector('#url');
const saveBtn = document.querySelector('#save');
const codeInfo = document.querySelector('#code-info');
const statusEl = document.querySelector('#status');
const preview = document.querySelector('#preview');
const downloadLink = document.querySelector('#download');
const shareBtn = document.querySelector('#share');
const copyBtn = document.querySelector('#copy');
const svgSource = document.querySelector('#svg-source');
const actionStatusEl = document.querySelector('#action-status');

// Així els errors es veuen a la pàgina, sense haver d'obrir la consola.
function setActionStatus(message, state = 'info') {
  actionStatusEl.textContent = message;
  actionStatusEl.dataset.state = state;
}

window.addEventListener('error', (e) => setActionStatus(`Error: ${e.message}`, 'error'));
window.addEventListener('unhandledrejection', (e) => setActionStatus(`Error: ${e.reason?.message ?? e.reason}`, 'error'));

const MARGIN = 1; // mòduls blancs entre el codi i el marc
const FRAME = 1; // gruix del marc

function renderSVG(grid) {
  // El marc negre és el límit del codi: no hi ha zona blanca exterior.
  const span = SIZE + 2 * (MARGIN + FRAME);
  const origin = FRAME + MARGIN;
  const inner = span - 2 * FRAME;

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${span} ${span}" shape-rendering="crispEdges" role="img" aria-label="Codi 6×6">`;
  svg += `<rect width="${span}" height="${span}" fill="#000000"/>`;
  svg += `<rect x="${FRAME}" y="${FRAME}" width="${inner}" height="${inner}" fill="#ffffff"/>`;
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      svg += `<rect x="${origin + c}" y="${origin + r}" width="1" height="1" fill="${LEVELS[grid[r][c]]}"/>`;
    }
  }
  svg += '</svg>';
  return svg;
}

let downloadURL = '';
let svgText = '';

// L'enllaç de descàrrega apunta al mateix SVG que es previsualitza.
function setDownload(svg) {
  const previous = downloadURL;
  downloadURL = svg ? URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })) : '';
  // No revoquis la URL anterior de seguida: el navegador encara pot estar llegint el blob.
  if (previous) setTimeout(() => URL.revokeObjectURL(previous), 5000);
  downloadLink.href = downloadURL || '#';
  downloadLink.setAttribute('aria-disabled', String(!svg));
}

function svgFile() {
  return new File([svgText], 'codi-6x6.svg', { type: 'image/svg+xml' });
}

function setStatus(message, state = 'info') {
  statusEl.textContent = message;
  statusEl.dataset.state = state;
}

function showCode(number, url) {
  const { grid } = encodeNumber(number);
  const svg = renderSVG(grid);
  preview.innerHTML = svg;
  svgText = svg;
  svgSource.value = svg;
  setDownload(svg);

  const check = decodeGrid(grid);
  const verified = check.ok && check.number === number;
  setStatus(`Codi ${number} · ${verified ? 'verificat' : 'no s’ha pogut verificar'}`, verified ? 'ok' : 'error');

  codeInfo.replaceChildren();
  const codeEl = document.createElement('strong');
  codeEl.textContent = `Codi ${number}`;
  const link = document.createElement('a');
  link.href = url;
  link.textContent = url;
  link.target = '_blank';
  link.rel = 'noopener';
  codeInfo.append(codeEl, ' → ', link);
}

async function save() {
  const url = urlInput.value.trim();
  if (!url) return setStatus('Escriu una URL.', 'error');
  saveBtn.disabled = true;
  setStatus('Guardant…');
  try {
    const response = await fetch('api/codes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error ?? `error ${response.status}`);
    showCode(body.number, body.url);
    setActionStatus(body.warning ?? '');
  } catch (err) {
    setStatus(`No s’ha pogut guardar: ${err.message}`, 'error');
  } finally {
    saveBtn.disabled = false;
  }
}

downloadLink.addEventListener('click', (event) => {
  if (!downloadURL) {
    event.preventDefault();
    return;
  }
  setActionStatus('Si la descàrrega no comença, fes servir «Comparteix» o copia l’SVG.');
});

// Alguns navegadors de mòbil (sobretot WebView) no descarreguen blobs: el full de compartir sí que hi sol funcionar.
if (typeof File === 'function' && navigator.canShare) {
  try {
    shareBtn.hidden = !navigator.canShare({ files: [new File([''], 'prova.svg', { type: 'image/svg+xml' })] });
  } catch {
    shareBtn.hidden = true;
  }
}

shareBtn.addEventListener('click', async () => {
  if (!svgText) return setActionStatus('No hi ha cap codi vàlid per compartir.', 'error');
  try {
    await navigator.share({ files: [svgFile()], title: 'Codi 6×6' });
    setActionStatus('Compartit.');
  } catch (err) {
    if (err.name !== 'AbortError') setActionStatus(`No s’ha pogut compartir: ${err.message}`, 'error');
  }
});

copyBtn.addEventListener('click', () => {
  if (!svgText) return setActionStatus('No hi ha cap codi vàlid per copiar.', 'error');
  svgSource.focus();
  svgSource.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  if (ok) {
    setActionStatus('SVG copiat al porta-retalls.');
    return;
  }
  navigator.clipboard?.writeText(svgText)?.then(
    () => setActionStatus('SVG copiat al porta-retalls.'),
    () => setActionStatus('No s’ha pogut copiar: el text està seleccionat, copia’l manualment.', 'error'),
  );
});

saveBtn.addEventListener('click', save);
urlInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') save();
});
