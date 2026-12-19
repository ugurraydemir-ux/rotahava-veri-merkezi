#!/usr/bin/env node
// Yedek yayın dosyasını (GitHub Pages) üretir: dist/index.json + dist/foto/
// Biçim GET /v1/kayitlar ile aynıdır (surum 2). Canlı kaynak Worker'dır; bu dosya yedektir.
// "faydali" sayısı yalnızca canlı API'de güncel; burada 0 yazılır.
// Kullanım: node scripts/indeks.mjs [kök-dizin] [çıktı-dizini]
import { mkdir, copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { dogrula, raporMetni } from "./dogrula.mjs";
import { apiKaydi, yasakAnahtarlar } from "./lib/kayit.js";
import { YAYIN_DEPO } from "./lib/sabitler.js";

export async function indeksOlustur(kok, cikti, depo = process.env.GITHUB_REPOSITORY || YAYIN_DEPO) {
  const s = await dogrula(kok);
  if (s.hatalar.length) throw new Error(raporMetni(s));

  const dosyalar = s.kayitlar.sort((a, b) => b.id.localeCompare(a.id));
  const kayitlar = dosyalar.map((k) => apiKaydi(k, depo));
  const indeks = { surum: 2, olusturma: new Date().toISOString(), kayitlar };
  const yasak = yasakAnahtarlar(indeks);
  if (yasak.length) throw new Error(`Yayın dosyasında yasak alan: ${yasak.join(", ")}`);

  await mkdir(path.join(cikti, "foto"), { recursive: true });
  let foto = 0;
  for (const k of dosyalar) {
    for (const f of k.fotolar) {
      await copyFile(path.join(kok, f), path.join(cikti, f));
      foto++;
    }
  }
  await writeFile(path.join(cikti, "index.json"), JSON.stringify(indeks));
  return { kayitSayisi: kayitlar.length, fotoSayisi: foto };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [kok = process.cwd(), cikti = path.join(kok, "dist")] = process.argv.slice(2);
  const s = await indeksOlustur(kok, cikti);
  console.log(`index.json yazıldı: ${s.kayitSayisi} kayıt, ${s.fotoSayisi} fotoğraf`);
}
