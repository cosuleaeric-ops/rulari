// Postările vechi au „/uploads/<cheie>”, pe care codul le trimitea spre Blob. Le punem direct pe R2,
// doar pentru cheile care există în R2. Restul (fișiere care nu au existat niciodată în Blob) rămân neatinse.
import fs from "node:fs";
import pg from "pg";
const e = Object.fromEntries((process.env.ENV_A ?? "").split("\n").map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]));
const chei = new Set(JSON.parse(fs.readFileSync("lista-a.json", "utf8")).map((x) => x.cheie_r2));
const scrie = process.env.MOD === "postari";
const c = new pg.Client({ connectionString: e.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await c.connect();
const rows = (await c.query(`select id, content_html from posts where content_html like '%/uploads/%'`)).rows;
let refs = 0, inR2 = 0, lipsa = 0, schimbate = 0;
const re = /\/uploads\/([^"'\s)]+)/g;
if (scrie) await c.query("begin");
for (const r of rows) {
  const nou = r.content_html.replace(re, (m, k) => {
    refs++;
    let key = k; try { key = decodeURIComponent(k); } catch {}
    if (chei.has(key)) { inR2++; return `https://www.ericcosulea.ro/r2/${k}`; }
    lipsa++; return m;
  });
  if (nou !== r.content_html) { schimbate++; if (scrie) await c.query(`update posts set content_html = $1 where id = $2`, [nou, r.id]); }
}
if (scrie) await c.query("commit");
console.log(`postari=${rows.length} referinte=${refs} in_r2=${inR2} lipsa=${lipsa} schimbate=${schimbate} scris=${scrie}`);
await c.end();
