// GET /labs/qr4/api/codes?number=…  → { number, url }
// Consulta la URL associada a un identificador de 40 bits.
export default async function (req) {
  const { getDB, gets } = req.data;
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });

  const raw = String(gets?.number ?? '');
  if (!/^\d{1,14}$/.test(raw) || Number(raw) > 2 ** 44 - 1) {
    return json({ error: 'Codi no vàlid.' }, 400);
  }
  const number = Number(raw);

  const db = getDB('6x6codes');
  db.run("CREATE TABLE IF NOT EXISTS codes (number INTEGER PRIMARY KEY, url TEXT NOT NULL, created_at INTEGER DEFAULT (strftime('%s','now')))");
  const row = db.query('SELECT url FROM codes WHERE number = ?').get(number);
  if (!row) return json({ error: 'Codi desconegut.' }, 404);
  return json({ number, url: row.url });
}
