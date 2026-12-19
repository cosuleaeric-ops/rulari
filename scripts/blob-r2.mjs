// Mută ce a rămas din Vercel Blob în R2 și rescrie adresele vechi din baze.
// MOD=scan: copiază în R2 fișierele lipsă (doar adaugă) și numără adresele din baze, fără scrieri în baze.
// MOD=scrie: la fel, apoi rescrie adresele într-o singură tranzacție pe bază.
// În log apar doar etichete neutre și numere; detaliile merg în RAPORT (fișier, nu log).
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import pg from "pg";
import { list } from "@vercel/blob";

const MOD = process.env.MOD === "scrie" ? "scrie" : "scan";
const raport = { mod: MOD, cand: new Date().toISOString(), magazii: {}, baze: {} };

function envDin(text) {
  const o = {};
  for (const l of text.split("\n")) {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) o[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return o;
}

const MAGAZII = [
  { eticheta: "A", env: "ENV_A", host: "4v3qkr3mrjun3eft.public.blob.vercel-storage.com", bucket: "rulari-uploads",
    lista: "lista-a.json", public: "https://www.ericcosulea.ro/r2/" },
  { eticheta: "B", env: "ENV_B", host: "jn2ztrmmqtkkwxv6.public.blob.vercel-storage.com", bucket: "cursuri-uploads",
    lista: "lista-b.json", public: "https://cursurilapahar.ro/_uploads/" },
];

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

const cheieDinUrl = (u, host) => decodeURIComponent(u.split(host + "/")[1].split(/[?#]/)[0]);
const urlR2 = (pub, key) => pub + key.split("/").map(encodeURIComponent).join("/");

for (const m of MAGAZII) {
  const e = envDin(process.env[m.env] ?? "");
  const r = { blob: 0, in_lista: 0, verificate: 0, copiate: 0, erori: 0, mb_copiat: 0 };
  raport.magazii[m.eticheta] = r;
  const vechi = new Set(JSON.parse(fs.readFileSync(m.lista, "utf8")).map((x) => x.cheie_r2 ?? x.cheie));
  const blobs = [];
  let cursor;
  do {
    const p = await list({ token: e.BLOB_READ_WRITE_TOKEN, limit: 1000, cursor });
    blobs.push(...p.blobs);
    cursor = p.hasMore ? p.cursor : undefined;
  } while (cursor);
  r.blob = blobs.length;
  const noi = blobs.filter((b) => !vechi.has(b.pathname));
  r.in_lista = blobs.length - noi.length;
  r.detalii_copiate = [];
  await pool(noi, 8, async (b) => {
    r.verificate++;
    const h = await fetch(urlR2(m.public, b.pathname), { method: "HEAD" });
    if (h.status === 200) return;
    try {
      let res = await fetch(b.url);
      if (res.status === 403) res = await fetch(b.downloadUrl ?? b.url, { headers: { authorization: `Bearer ${e.BLOB_READ_WRITE_TOKEN}` } });
      if (!res.ok) throw new Error("download " + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      const f = `/tmp/obj-${Math.random().toString(36).slice(2)}`;
      fs.writeFileSync(f, buf);
      const ct = res.headers.get("content-type") ?? "application/octet-stream";
      execFileSync("npx", ["wrangler", "r2", "object", "put", `${m.bucket}/${b.pathname}`, "--file", f, "--content-type", ct, "--remote"], { stdio: "pipe" });
      fs.unlinkSync(f);
      const v = await fetch(urlR2(m.public, b.pathname), { method: "HEAD" });
      if (v.status !== 200) throw new Error("verificare " + v.status);
      r.copiate++; r.mb_copiat += buf.length / 1e6;
      r.detalii_copiate.push(b.pathname);
    } catch (err) {
      r.erori++;
      (r.detalii_erori ??= []).push({ cheie: b.pathname, eroare: String(err.message).slice(0, 300), stderr: String(err.stderr ?? "").slice(-600) });
    }
  });
  r.toate_cheile = new Set([...vechi, ...blobs.map((b) => b.pathname)]);
  console.log(`magazia ${m.eticheta}: blob=${r.blob} noi=${r.verificate} copiate=${r.copiate} erori=${r.erori}`);
}

// Bazele: [eticheta, variabila cu fișierul .env, ce magazii pot apărea, tabele unde adresa rămâne relativă]
const BAZE = [
  { eticheta: "A", env: "ENV_A", magazii: ["A", "B"] },
  { eticheta: "B", env: "ENV_B", magazii: ["A", "B"], relative: { B: { settings: "/_uploads/" } } },
  { eticheta: "C", env: "ENV_C", magazii: ["A", "B"] },
];

for (const b of BAZE) {
  const e = envDin(process.env[b.env] ?? "");
  const r = { coloane: [], total_randuri: 0, adrese_lipsa_in_r2: [] };
  raport.baze[b.eticheta] = r;
  if (!e.DATABASE_URL) { r.eroare = "fara DATABASE_URL"; console.log(`baza ${b.eticheta}: lipsa`); continue; }
  const c = new pg.Client({ connectionString: e.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await c.connect();
  const cols = (await c.query(`
    select n.nspname s, t.relname t, a.attname c, format_type(a.atttypid, a.atttypmod) tip
    from pg_attribute a join pg_class t on t.oid = a.attrelid join pg_namespace n on n.oid = t.relnamespace
    where t.relkind = 'r' and a.attnum > 0 and not a.attisdropped
      and n.nspname not in ('pg_catalog','information_schema','auth','storage','realtime','supabase_functions','extensions','graphql','graphql_public','vault','pgsodium','net','cron','drizzle','_realtime','supabase_migrations','pgbouncer','neon_auth')
      and (format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying|json|jsonb)' )`)).rows;
  const tinte = [];
  for (const col of cols) {
    const id = `"${col.s}"."${col.t}"`, cn = `"${col.c}"`;
    for (const mk of b.magazii) {
      const m = MAGAZII.find((x) => x.eticheta === mk);
      const n = Number((await c.query(`select count(*) n from ${id} where ${cn}::text like $1`, [`%${m.host}%`])).rows[0].n);
      if (!n) continue;
      const dest = b.relative?.[mk]?.[col.t] ?? m.public;
      tinte.push({ ...col, id, cn, m, n, dest });
      r.coloane.push({ tabel: `${col.s}.${col.t}`, coloana: col.c, tip: col.tip, magazia: mk, randuri: n, inlocuire: dest });
      r.total_randuri += n;
      // cheile pomenite trebuie să existe în R2
      const rows = (await c.query(`select ${cn}::text v from ${id} where ${cn}::text like $1`, [`%${m.host}%`])).rows;
      const re = new RegExp(`https://${m.host.replace(/\./g, "\\.")}/[^"'\\s)<>\\\\]+`, "g");
      for (const row of rows) for (const u of row.v.match(re) ?? []) {
        let k; try { k = cheieDinUrl(u, m.host); } catch { k = u; }
        if (!raport.magazii[mk].toate_cheile.has(k)) r.adrese_lipsa_in_r2.push(u);
      }
    }
  }
  r.adrese_lipsa_in_r2 = [...new Set(r.adrese_lipsa_in_r2)];
  console.log(`baza ${b.eticheta}: coloane=${r.coloane.length} randuri=${r.total_randuri} lipsa_r2=${r.adrese_lipsa_in_r2.length}`);
  if (MOD === "scrie" && tinte.length) {
    await c.query("begin");
    try {
      for (const t of tinte) {
        const cast = `::${t.tip}`;
        const res = await c.query(`update ${t.id} set ${t.cn} = replace(${t.cn}::text, $1, $2)${cast} where ${t.cn}::text like $3`,
          [`https://${t.m.host}/`, t.dest, `%${t.m.host}%`]);
        t.actualizate = res.rowCount;
      }
      await c.query("commit");
      r.scris = tinte.map((t) => ({ tabel: `${t.s}.${t.t}`, coloana: t.c, randuri: t.actualizate }));
      console.log(`baza ${b.eticheta}: scris ${tinte.reduce((s, t) => s + t.actualizate, 0)} randuri`);
    } catch (err) {
      await c.query("rollback");
      r.eroare_scriere = String(err.message);
      console.log(`baza ${b.eticheta}: rollback`);
    }
  }
  await c.end();
}

for (const m of Object.values(raport.magazii)) delete m.toate_cheile;
fs.writeFileSync(process.env.RAPORT ?? "raport.json", JSON.stringify(raport, null, 1));
