#!/usr/bin/env node
// Depodaki tüm kayıtları ve fotoğrafları denetler.
// Kullanım: node scripts/dogrula.mjs [kök-dizin] [--rapor sonuc.md]
// Hata varsa çıkış kodu 1 olur.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { kayitDosyasiDogrula, kayitYolu } from "./lib/kayit.js";
import { fotoSorunu } from "./lib/gorsel.js";

async function dosyaListesi(dizin, onek = "") {
  let girdiler;
  try {
    girdiler = await readdir(dizin, { withFileTypes: true });
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const sonuc = [];
  for (const g of girdiler) {
    const goreli = onek ? `${onek}/${g.name}` : g.name;
    if (g.isDirectory()) sonuc.push(...(await dosyaListesi(path.join(dizin, g.name), goreli)));
    else sonuc.push(goreli);
  }
  return sonuc.sort();
}

const gizliMi = (yol) => path.posix.basename(yol).startsWith(".");

export async function dogrula(kok) {
  const hatalar = [];
  const uyarilar = [];
  const kayitlar = [];
  const idler = new Set();
  const atifliFotolar = new Set();

  for (const goreli of await dosyaListesi(path.join(kok, "kayitlar"))) {
    if (gizliMi(goreli)) continue;
    const yol = `kayitlar/${goreli}`;
    if (!yol.endsWith(".json")) {
      hatalar.push(`${yol}: kayitlar/ klasöründe yalnızca .json dosyası olabilir`);
      continue;
    }
    let k;
    try {
      k = JSON.parse(await readFile(path.join(kok, yol), "utf8"));
    } catch {
      hatalar.push(`${yol}: geçerli JSON değil`);
      continue;
    }
    const h = kayitDosyasiDogrula(k);
    if (h.length === 0) {
      const beklenen = kayitYolu(k.id, k.lat, k.lon);
      if (yol !== beklenen) h.push(`dosya yolu ${beklenen} olmalı`);
      if (idler.has(k.id)) h.push(`aynı id birden fazla kayıtta: ${k.id}`);
      for (const f of k.fotolar) {
        atifliFotolar.add(f);
        try {
          await readFile(path.join(kok, f));
        } catch {
          h.push(`fotoğraf bulunamadı: ${f}`);
        }
      }
    }
    if (h.length) hatalar.push(...h.map((x) => `${yol}: ${x}`));
    else {
      idler.add(k.id);
      kayitlar.push(k);
    }
  }

  let fotoSayisi = 0;
  for (const goreli of await dosyaListesi(path.join(kok, "foto"))) {
    if (gizliMi(goreli)) continue;
    const yol = `foto/${goreli}`;
    fotoSayisi++;
    const m = /^foto\/\d{8}-[0-9a-f]{8}-[1-3]\.(webp|jpg)$/.exec(yol);
    if (!m) {
      hatalar.push(`${yol}: dosya adı geçersiz (foto/<kayit_id>-<1..3>.webp|jpg)`);
      continue;
    }
    const sorun = fotoSorunu(await readFile(path.join(kok, yol)), m[1] === "jpg" ? "jpeg" : "webp");
    if (sorun) hatalar.push(`${yol}: ${sorun.hata}`);
    if (!atifliFotolar.has(yol)) uyarilar.push(`${yol}: hiçbir kayıtta kullanılmıyor (yayınlanmayacak)`);
  }

  return { hatalar, uyarilar, kayitlar, kayitSayisi: kayitlar.length, fotoSayisi };
}

export function raporMetni(s) {
  const basarili = s.hatalar.length === 0;
  let r = basarili
    ? `### ✅ Otomatik kontrol başarılı\n\n${s.kayitSayisi} kayıt, ${s.fotoSayisi} fotoğraf denetlendi (şema, kişisel veri alanları, fotoğraf boyutu ≤400 KB, EXIF yok).\n`
    : `### ❌ Otomatik kontrol başarısız\n\nBu değişiklik **onaylanmamalı** (merge etmeyin). Sorunlar:\n\n${s.hatalar.map((h) => `- ${h}`).join("\n")}\n`;
  if (s.uyarilar.length) r += `\n**Uyarılar:**\n${s.uyarilar.map((u) => `- ${u}`).join("\n")}\n`;
  return r;
}

async function ana() {
  const argv = process.argv.slice(2);
  const ri = argv.indexOf("--rapor");
  const raporYolu = ri >= 0 ? argv[ri + 1] : null;
  const kok = argv.find((a, i) => !a.startsWith("--") && (ri < 0 || i !== ri + 1)) || process.cwd();
  const s = await dogrula(kok);
  const metin = raporMetni(s);
  console.log(metin);
  if (raporYolu) await writeFile(raporYolu, metin);
  if (s.hatalar.length) process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await ana();
