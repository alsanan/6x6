// POST /labs/6x6/api/codes  { url } → { number, url, published }
// Genera un identificador aleatori de 44 bits, l'associa a la URL, el guarda a
// SQLite i publica codes/<número>.html al repositori git (commit i push).
import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const APP_DIR = '/var/www/ixis.app/public/labs/6x6';
const GIT_DIR = '/home/alsanan/6x6.git';
const DEPLOY_KEY = '/home/alsanan/6x6-keys/deploy';
const KNOWN_HOSTS = '/home/alsanan/6x6-keys/known_hosts';

function redirectPage(number, url) {
  const escaped = url.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return `<!doctype html>
<html lang="ca">
<head>
<meta charset="utf-8">
<title>6x6 · ${number}</title>
<link rel="canonical" href="${escaped}">
<meta http-equiv="refresh" content="0; url=${escaped}">
</head>
<body>
<p>Redirigint a <a href="${escaped}">${escaped}</a>…</p>
</body>
</html>
`;
}

function gitEnv() {
  return {
    ...process.env,
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'safe.directory',
    GIT_CONFIG_VALUE_0: APP_DIR,
    GIT_CONFIG_KEY_1: 'safe.directory',
    GIT_CONFIG_VALUE_1: GIT_DIR,
    GIT_AUTHOR_NAME: '6x6 bot',
    GIT_AUTHOR_EMAIL: '6x6@ixis.app',
    GIT_COMMITTER_NAME: '6x6 bot',
    GIT_COMMITTER_EMAIL: '6x6@ixis.app',
  };
}

const git = (...args) => run('git', ['-C', APP_DIR, ...args], { env: gitEnv(), timeout: 25000 });

// OpenSSH rebutja claus llegibles pel grup (640). Si cal, es fa una còpia
// privada 600, només per al push, i s'esborra després.
let keySeq = 0;
async function privateKey() {
  const info = await stat(DEPLOY_KEY);
  if ((info.mode & 0o077) === 0) return { path: DEPLOY_KEY, cleanup: async () => {} };
  const copy = join(tmpdir(), `6x6-key-${process.pid}-${++keySeq}`);
  await copyFile(DEPLOY_KEY, copy);
  await chmod(copy, 0o600);
  return { path: copy, cleanup: () => unlink(copy).catch(() => {}) };
}

async function push(keyPath) {
  await run('git', ['-C', APP_DIR, 'push', 'origin', 'main'], {
    env: {
      ...gitEnv(),
      GIT_SSH_COMMAND: `ssh -i ${keyPath} -o IdentitiesOnly=yes -o UserKnownHostsFile=${KNOWN_HOSTS} -o StrictHostKeyChecking=yes`,
    },
    timeout: 25000,
  });
}

// Un codi a la vegada: el commit no suporta escriptures concurrents.
let queue = Promise.resolve();
function serialized(task) {
  const result = queue.then(task, task);
  queue = result.catch(() => {});
  return result;
}

export default async function (req) {
  const { getDB, posts } = req.data;
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });

  let parsed = null;
  try {
    parsed = new URL(String(posts?.url ?? '').trim());
  } catch {
    parsed = null;
  }
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    return json({ error: 'Cal una URL http o https.' }, 400);
  }

  const db = getDB('6x6codes');
  db.run("CREATE TABLE IF NOT EXISTS codes (number INTEGER PRIMARY KEY, url TEXT NOT NULL, created_at INTEGER DEFAULT (strftime('%s','now')))");

  const exists = db.query('SELECT 1 FROM codes WHERE number = ?');
  let number;
  do {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    number = bytes.subarray(0, 5).reduce((n, b) => n * 256 + b, 0) * 16 + (bytes[5] & 0x0f);
  } while (exists.get(number));

  db.query('INSERT INTO codes (number, url) VALUES (?, ?)').run(number, parsed.href);

  const file = join(APP_DIR, 'codes', `${number}.html`);
  await mkdir(join(APP_DIR, 'codes'), { recursive: true });
  await Bun.write(file, redirectPage(number, parsed.href));

  let published = true;
  let warning = null;
  try {
    await serialized(async () => {
      await git('add', '--', `codes/${number}.html`);
      await git('commit', '-m', `codi ${number}`, '--', `codes/${number}.html`);
      const key = await privateKey();
      try {
        await push(key.path);
      } finally {
        await key.cleanup();
      }
    });
  } catch (err) {
    published = false;
    const detail = String(err.stderr || err.message || err).trim().slice(0, 300);
    warning = `El codi s’ha guardat, però no s’ha pogut publicar a git: ${detail}`;
  }

  return json({ number, url: parsed.href, published, warning });
}
