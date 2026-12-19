// Logo și favicon: din căile vechi (care cădeau pe Blob) pe R2. Doar dacă valoarea e exact cea veche.
import pg from "pg";
const e = Object.fromEntries((process.env.ENV_B ?? "").split("\n").map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]));
const c = new pg.Client({ connectionString: e.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await c.connect();
await c.query("begin");
const a = await c.query(`update settings set value = $1::jsonb, updated_at = now() where key = 'logo_path' and value = $2::jsonb`, [JSON.stringify("/_uploads/uploads/logo-1775903455.png"), JSON.stringify("/assets/images/uploads/logo-1775903455.png")]);
const b = await c.query(`update settings set value = $1::jsonb, updated_at = now() where key = 'favicon_path' and value = $2::jsonb`, [JSON.stringify("/_uploads/uploads/favicon.png"), JSON.stringify("/favicon.png")]);
await c.query("commit");
console.log(`setari: ${a.rowCount} + ${b.rowCount}`);
await c.end();
