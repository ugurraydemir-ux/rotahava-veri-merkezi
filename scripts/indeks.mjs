#!/usr/bin/env node
// Onaylanmış kayıtlardan yayın dosyasını üretir: dist/index.json + dist/foto/
// Kullanım: node scripts/indeks.mjs [kök-dizin] [çıktı-dizini]
import { mkdir, copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { dogrula, raporMetni } from "./dogrula.mjs";
import { yayinKaydi, yasakAnahtarlar } from "./lib/kayit.js";

export async function indeksOlustur(kok, cikti) {
  const s = await dogrula(kok);
  if (s.hatalar.length) throw new Error(raporMetni(s));

  const kayitlar = s.kayitlar.sort((a, b) => a.id.localeCompare(b.id)).map(yayinKaydi);
  const indeks = { surum: 1, olusturma: new Date().toISOString(), kayitlar };
  const yasak = yasakAnahtarlar(indeks);
  if (yasak.length) throw new Error(`Yayın dosyasında yasak alan: ${yasak.join(", ")}`);

  await mkdir(path.join(cikti, "foto"), { recursive: true });
  let foto = 0;
  for (const k of kayitlar) {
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
