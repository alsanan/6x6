import { CODE_CELLS, LEVELS } from './codec.js?v=3';
import { readCode } from './vision.js?v=3';

const video = document.querySelector('#camera');
const overlay = document.querySelector('#overlay');
const resultEl = document.querySelector('#result');
const cameraStatus = document.querySelector('#camera-status');
const startBtn = document.querySelector('#start');
const stopBtn = document.querySelector('#stop');
const fileInput = document.querySelector('#image');
const gridPreview = document.querySelector('#grid-preview');
const correctionEl = document.querySelector('#correction');
const resolvedEl = document.querySelector('#resolved');

const work = document.createElement('canvas');
const workCtx = work.getContext('2d', { willReadFrequently: true });

let stream = null;
let running = false;
let lastRun = 0;

// Cel·les (en la graella ja orientada) que porta cada símbol de la paraula de codi.
function cellForSymbol(index) {
  return [CODE_CELLS[2 * index], CODE_CELLS[2 * index + 1]];
}

function drawGrid(grid, errors = []) {
  const ctx = gridPreview.getContext('2d');
  ctx.clearRect(0, 0, 6, 6);
  if (!grid) return;
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 6; c++) {
      ctx.fillStyle = LEVELS[grid[r][c]];
      ctx.fillRect(c, r, 1, 1);
    }
  }
  // Marca les cel·les que ha hagut de corregir el Reed-Solomon.
  ctx.strokeStyle = '#e11';
  ctx.lineWidth = 0.15;
  for (const index of errors) {
    for (const [r, c] of cellForSymbol(index)) {
      ctx.strokeRect(c + 0.075, r + 0.075, 0.85, 0.85);
    }
  }
}

// Estabilitat: només s'actua quan el mateix número surt en lectures seguides.
// Així una lectura esporàdica dolenta no mou la interfície.
let candidate = { number: null, count: 0 };
function isStable(number) {
  if (number === candidate.number) candidate.count++;
  else candidate = { number, count: 1 };
  return candidate.count >= 2;
}

// Només s'hi mostra res quan la descodificació és correcta.
function showResult(result, { requireStable = false } = {}) {
  if (!result.ok) return;
  const number = result.number;
  if (requireStable && !isStable(number)) return;

  const corrected = result.errors?.length ?? 0;
  resultEl.textContent = `Codi ${number}`;
  resultEl.dataset.state = 'ok';
  correctionEl.textContent =
    corrected === 0
      ? 'Sense correcció d’errors.'
      : `Correcció d’errors: ${corrected} símbol${corrected > 1 ? 's' : ''} corregit${corrected > 1 ? 's' : ''} (màxim 2).`;
  correctionEl.dataset.state = corrected === 0 ? 'none' : 'used';
  drawGrid(result.oriented, result.errors);
  resolveCode(number);
}

// Resolutors en ordre: el servei local i després còpies del registre a git.
// Cada codi és un fitxer: codes/<número>.html amb una redirecció.
function urlFromRedirectPage(html) {
  const canonical = html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i);
  if (canonical) return canonical[1];
  const refresh = html.match(/url=([^"\s>]+)/i);
  return refresh ? refresh[1] : null;
}

const RESOLVERS = [
  async (number) => {
    const response = await fetch(`api/codes?number=${number}`);
    if (!response.ok) return null;
    const body = await response.json().catch(() => ({}));
    return body.url ?? null;
  },
  async (number) => {
    const response = await fetch(`https://raw.githubusercontent.com/alsanan/6x6/main/codes/${number}.html`);
    return response.ok ? urlFromRedirectPage(await response.text()) : null;
  },
  async (number) => {
    const response = await fetch(`https://cdn.jsdelivr.net/gh/alsanan/6x6@main/codes/${number}.html`);
    return response.ok ? urlFromRedirectPage(await response.text()) : null;
  },
];

// Demana la URL associada al codi i intenta obrir-la en una pestanya nova.
// L'obertura automàtica pot quedar bloquejada (no hi ha gest de l'usuari):
// per això sempre es deixa l'enllaç visible. Cada codi s'obre com a màxim un cop
// per càrrega de pàgina; si es tanca la pestanya, l'enllaç roman per tocar-lo.
const lookups = new Map(); // number → { url } | { error }
const opened = new Set();
let displayed = null; // { number, url } | { number, error }
let resolveId = 0;

function renderResolved() {
  resolvedEl.replaceChildren();
  if (!displayed) return;
  if (displayed.url) {
    const link = document.createElement('a');
    link.href = displayed.url;
    link.textContent = displayed.url;
    link.target = '_blank';
    link.rel = 'noopener';
    resolvedEl.append('Obre: ', link);
    resolvedEl.dataset.state = 'ok';
  } else {
    resolvedEl.textContent = displayed.error;
    resolvedEl.dataset.state = 'error';
  }
}

async function resolveCode(number) {
  let entry = lookups.get(number);
  if (!entry) {
    const id = ++resolveId;
    entry = { error: 'No s’ha trobat cap URL per a aquest codi.' };
    for (const resolver of RESOLVERS) {
      try {
        const url = await resolver(number);
        if (url) {
          entry = { url };
          break;
        }
      } catch {
        // es prova el resolutor següent
      }
    }
    lookups.set(number, entry);
    if (id !== resolveId) return; // una consulta més nova mana
  }
  if (entry.url) {
    displayed = { number, url: entry.url };
    if (!opened.has(number)) {
      opened.add(number);
      window.open(entry.url, '_blank', 'noopener');
    }
  } else if (!displayed?.url) {
    // Un error no ha de tapar una URL que ja s'ha mostrat.
    displayed = { number, error: entry.error };
  }
  renderResolved();
}

function drawOverlay(result, scale) {
  if (overlay.width !== video.videoWidth) {
    overlay.width = video.videoWidth;
    overlay.height = video.videoHeight;
  }
  const ctx = overlay.getContext('2d');
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (!result.corners) return;
  ctx.beginPath();
  result.corners.forEach(([x, y], i) => {
    if (i) ctx.lineTo(x / scale, y / scale);
    else ctx.moveTo(x / scale, y / scale);
  });
  ctx.closePath();
  ctx.lineWidth = Math.max(2, overlay.width / 150);
  ctx.strokeStyle = result.ok ? '#2f7d32' : '#eab308';
  ctx.stroke();
}

function processFrame() {
  // Es processa a una amplada màxima de 480 px: prou per al codi i ràpid al mòbil.
  const scale = Math.min(1, 480 / video.videoWidth);
  work.width = Math.round(video.videoWidth * scale);
  work.height = Math.round(video.videoHeight * scale);
  workCtx.drawImage(video, 0, 0, work.width, work.height);
  const result = readCode(workCtx.getImageData(0, 0, work.width, work.height));
  drawOverlay(result, scale);
  showResult(result, { requireStable: true });
}

function loop(now) {
  if (!running) return;
  if (now - lastRun > 200 && video.videoWidth) {
    lastRun = now;
    processFrame();
  }
  requestAnimationFrame(loop);
}

async function start() {
  if (!navigator.mediaDevices?.getUserMedia) {
    cameraStatus.textContent = 'La càmera necessita HTTPS i un navegador modern.';
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
    cameraStatus.textContent = '';
    startBtn.hidden = true;
    stopBtn.hidden = false;
    running = true;
    requestAnimationFrame(loop);
  } catch (err) {
    cameraStatus.textContent = `No s’ha pogut obrir la càmera: ${err.message}`;
  }
}

function stop() {
  running = false;
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  video.srcObject = null;
  startBtn.hidden = false;
  stopBtn.hidden = true;
}

startBtn.addEventListener('click', start);
stopBtn.addEventListener('click', stop);
window.addEventListener('pagehide', stop);

fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  if (!file) return;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 640 / bitmap.width);
  work.width = Math.round(bitmap.width * scale);
  work.height = Math.round(bitmap.height * scale);
  workCtx.drawImage(bitmap, 0, 0, work.width, work.height);
  showResult(readCode(workCtx.getImageData(0, 0, work.width, work.height)));
  overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
  bitmap.close?.();
});

window.addEventListener('error', (e) => {
  cameraStatus.textContent = `Error: ${e.message}`;
});
