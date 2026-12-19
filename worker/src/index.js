// RotaHava Veri Merkezi — Cloudflare Worker (v2: anında yayın, onay yok)
// Canlı veri: Durable Object (VeriDeposu). Açık arşiv: fotoğraf ve kayıt dosyaları doğrudan
// açık deponun main dalına commit'lenir. Gizlenen kayıtlar gizli depoya (gizlenen/<id>/) taşınır.
// KVKK: cihaz_anahtari ve IP hiçbir yere yazılmaz; uye_kodu (16 hex) asla dışarı verilmez.
import {
  koyKaydiDogrula, silDogrula, bildirDogrula, kayitVeCihazDogrula, IstekHatasi,
} from "./dogrulama.js";
import { uyeKodu, ipOzeti, gunDamgasi, tarihDamgasi, kayitIdUret, geceYarisinaSaniye } from "./kimlik.js";
import { GitHub } from "./github.js";
import { gonderiDenetle } from "./moderasyon.js";
import { VeriDeposu, depoIstemcisi } from "./depo.js";
import { bildirimBasligi, bildirimGovdesi } from "./pr-govde.js";
import {
  aisBboxDogrula, gemileriSec, aisYaniti, ornekGemiler, aisSaglayicisi, karolar, onbellekliGemiler, KARO_SURE_MS,
} from "./ais.js";
import { fotoSorunu } from "../../scripts/lib/gorsel.js";
import {
  icKayitOlustur, dosyaKaydi, apiKaydi, kayitYolu, kayitDosyasiDogrula,
} from "../../scripts/lib/kayit.js";
import {
  MAX_GOVDE_BAYT, SINIR, ETIKET, GIZLEME_ESIGI, KAYIT_ID_RE, UYE_KODU_RE,
} from "../../scripts/lib/sabitler.js";

export { VeriDeposu };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};

function json(veri, durum = 200, ek = {}) {
  return new Response(JSON.stringify(veri), {
    status: durum,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS, ...ek },
  });
}
const hataYaniti = (durum, mesaj, ek, ekVeri) => json({ hata: mesaj, ...ekVeri }, durum, ek);
const hata = (durum, mesaj) => {
  throw new IstekHatasi(durum, mesaj);
};

async function govdeOku(istek) {
  const beyan = Number(istek.headers.get("Content-Length") || 0);
  if (beyan > MAX_GOVDE_BAYT) hata(413, "İstek çok büyük.");
  const bayt = await istek.arrayBuffer();
  if (bayt.byteLength > MAX_GOVDE_BAYT) hata(413, "İstek çok büyük.");
  try {
    return JSON.parse(new TextDecoder().decode(bayt));
  } catch {
    return hata(400, "Geçersiz JSON.");
  }
}

function ortamiDenetle(env) {
  if (!env.GITHUB_TOKEN || !env.HMAC_SECRET || !env.DEPO || !env.ONAY_REPO || !env.YAYIN_REPO)
    hata(500, "Sunucu yapılandırması eksik.");
}

const istemciIp = (istek) => istek.headers.get("CF-Connecting-IP") || "yerel";
const yayinGH = (env) => new GitHub({ token: env.GITHUB_TOKEN, depo: env.YAYIN_REPO });
const onayGH = (env) => new GitHub({ token: env.GITHUB_TOKEN, depo: env.ONAY_REPO });
const dosyaAdi = (yol) => yol.split("/").at(-1);
const turu = (yol) => (yol.endsWith(".jpg") ? "jpeg" : "webp");

/** Günlük sayaçlar (DO içinde). Biri doluysa 429. */
async function sinirUygula(depo, sayaclar) {
  const r = await depo("sinir", { gun: gunDamgasi(), sayaclar });
  if (!r.ok)
    throw new IstekHatasi(429, "Günlük sınıra ulaştınız. Lütfen yarın tekrar deneyin.", {
      "Retry-After": String(geceYarisinaSaniye()),
    });
}

async function ipAnahtari(env, istek) {
  return ipOzeti(env.HMAC_SECRET, istemciIp(istek), gunDamgasi());
}

// ---------- Önbellek (Cache API; workers.dev'de etkisizdir, özel alan adında çalışır) ----------
const LISTE_YOLU = "/v1/kayitlar";
async function onbellekSil(istek) {
  try {
    await caches.default.delete(new Request(new URL(LISTE_YOLU, istek.url).toString()));
  } catch {
    /* önbellek yok */
  }
}

// ---------- Arşiv (GitHub) işlemleri ----------
const kayitDosyasi = (k) => ({
  yol: kayitYolu(k.id, k.lat, k.lon),
  icerik: JSON.stringify(dosyaKaydi(k), null, 2) + "\n",
  kodlama: "utf-8",
});
const arsivYollari = (k) => [kayitYolu(k.id, k.lat, k.lon), ...k.fotolar];
const gizliYollar = (k) => [`gizlenen/${k.id}/kayit.json`, ...k.fotolar.map((f) => `gizlenen/${k.id}/${dosyaAdi(f)}`)];

/** Kayıtları açık arşivden (ve gizliyse gizli depodan) siler. */
async function arsivdenKaldir(env, kayitlar, mesaj) {
  if (!kayitlar.length) return;
  await yayinGH(env).dogrudanCommit({
    mesaj, dosyalar: kayitlar.flatMap(arsivYollari).map((yol) => ({ yol, sil: true })),
  });
  const gizliler = kayitlar.filter((k) => k.gizli);
  if (gizliler.length)
    await onayGH(env).dogrudanCommit({
      mesaj, dosyalar: gizliler.flatMap(gizliYollar).map((yol) => ({ yol, sil: true })),
    });
}

/** Kaydı açık arşivden kaldırıp bir kopyasını gizli depoya (gizlenen/<id>/) taşır. */
async function gizle(env, k, neden) {
  const yayin = yayinGH(env);
  const fotolar = [];
  for (const f of k.fotolar) {
    const b64 = await yayin.dosyaBase64(f);
    if (b64) fotolar.push({ yol: `gizlenen/${k.id}/${dosyaAdi(f)}`, icerik: b64, kodlama: "base64" });
  }
  const kopya = { ...dosyaKaydi(k), gizlenme: { tarih: tarihDamgasi(), neden } };
  await onayGH(env).dogrudanCommit({
    mesaj: `Gizlendi: ${k.id}`,
    dosyalar: [{ yol: `gizlenen/${k.id}/kayit.json`, icerik: JSON.stringify(kopya, null, 2) + "\n", kodlama: "utf-8" }, ...fotolar],
  });
  await yayin.dogrudanCommit({ mesaj: `Gizlendi: ${k.id}`, dosyalar: arsivYollari(k).map((yol) => ({ yol, sil: true })) });
}

// ---------- POST /v1/koy-kaydi ----------
async function koyKaydi(istek, env, depo) {
  const g = await govdeOku(istek);
  const { veri, cihazAnahtari, fotolar } = koyKaydiDogrula(g);
  const kod = await uyeKodu(env.HMAC_SECRET, cihazAnahtari);
  const ipH = await ipAnahtari(env, istek);
  await sinirUygula(depo, [[`ip:${ipH}`, SINIR.ipGunluk], [`u:${kod}`, SINIR.uyeGunluk]]);

  // Kesin ret süzgeci. Uygunsuzsa hiçbir şey saklanmaz.
  const denetim = await gonderiDenetle(env.AI, { fotolar, metinler: [veri.koy_adi, veri.notlar] });
  if (denetim.karar === "ret-gorsel")
    throw new IstekHatasi(422, "Uygunsuz görsel reddedildi", undefined, { kod: "uygunsuz_gorsel", neden: denetim.neden });
  if (denetim.karar === "ret-metin")
    throw new IstekHatasi(422, "Uygunsuz metin reddedildi", undefined, { kod: "uygunsuz_metin", neden: denetim.neden });

  const id = kayitIdUret();
  const kayit = icKayitOlustur(veri, {
    id, uyeKodu: kod, olusturma: tarihDamgasi(), fotoTurleri: fotolar.map((f) => f.tur),
    denetlenemedi: denetim.denetlenemedi,
  });
  // Önce arşiv (fotoğraf adresleri hemen çalışsın), sonra canlı depo.
  await yayinGH(env).dogrudanCommit({
    mesaj: `Yeni kayıt: ${id}`,
    dosyalar: [kayitDosyasi(kayit), ...fotolar.map((f, i) => ({ yol: kayit.fotolar[i], icerik: f.b64, kodlama: "base64" }))],
  });
  await depo("ekle", { kayit });
  await onbellekSil(istek);
  return json({ kayit_id: id, durum: "yayinda", kayit: apiKaydi(kayit, env.YAYIN_REPO) }, 201);
}

// ---------- GET /v1/kayitlar ----------
const RAD = Math.PI / 180;
function mesafeM(lat1, lon1, lat2, lon2) {
  const a = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 +
    Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

async function kayitlar(istek, env, depo, ctx) {
  const url = new URL(istek.url);
  const q = ["lat", "lon", "r"].map((a) => url.searchParams.get(a));
  let filtre = null;
  if (q.some((x) => x !== null)) {
    const [lat, lon, r] = q.map(Number);
    if (q.some((x) => x === null || x === "") || ![lat, lon, r].every(Number.isFinite) ||
        Math.abs(lat) > 90 || Math.abs(lon) > 180 || r <= 0 || r > 500_000)
      hata(400, "lat, lon ve r (metre, en fazla 500000) birlikte ve geçerli olmalı.");
    filtre = { lat, lon, r };
  }

  let onbellek = null;
  try {
    onbellek = caches.default;
    const v = await onbellek.match(istek);
    if (v) return v;
  } catch {
    onbellek = null;
  }

  const { kayitlar: liste } = await depo("listele", {});
  const secilen = liste
    .filter((k) => !k.gizli && (!filtre || mesafeM(filtre.lat, filtre.lon, k.lat, k.lon) <= filtre.r))
    .sort((a, b) => (a.id < b.id ? 1 : -1))
    .map((k) => apiKaydi(k, env.YAYIN_REPO));
  const y = json(
    { surum: 2, olusturma: new Date().toISOString(), kayitlar: secilen },
    200,
    { "Cache-Control": "public, max-age=60" },
  );
  if (onbellek && ctx?.waitUntil) ctx.waitUntil(onbellek.put(istek, y.clone()).catch(() => {}));
  return y;
}

// ---------- POST /v1/kayit-sil ----------
async function kayitSil(istek, env, depo) {
  const { kayit_id, cihazAnahtari } = kayitVeCihazDogrula(await govdeOku(istek));
  const kod = await uyeKodu(env.HMAC_SECRET, cihazAnahtari);
  await sinirUygula(depo, [[`ks:${await ipAnahtari(env, istek)}`, SINIR.kayitSilIpGunluk]]);
  const { kayit } = await depo("getir", { id: kayit_id });
  if (!kayit) hata(404, "Kayıt bulunamadı.");
  if (kayit.uye_kodu !== kod) hata(403, "Bu kayıt size ait değil");
  await arsivdenKaldir(env, [kayit], `Kayıt silindi: ${kayit_id}`);
  await depo("sil", { id: kayit_id, uyeKodu: kod });
  await onbellekSil(istek);
  return json({ durum: "silindi" });
}

// ---------- POST /v1/sil (üyenin tüm kayıtları) ----------
async function uyeSil(istek, env, depo) {
  const { cihazAnahtari } = silDogrula(await govdeOku(istek));
  const kod = await uyeKodu(env.HMAC_SECRET, cihazAnahtari);
  await sinirUygula(depo, [[`sil:${await ipAnahtari(env, istek)}`, SINIR.silIpGunluk]]);
  const { kayitlar: liste } = await depo("uyeKayitlari", { uyeKodu: kod });
  await arsivdenKaldir(env, liste, `Üye verileri silindi (${liste.length} kayıt)`);
  const { kayitlar: silinen } = await depo("uyeSil", { uyeKodu: kod });
  await onbellekSil(istek);
  return json({ durum: "silindi", adet: silinen.length });
}

// ---------- POST /v1/bildir ----------
async function bildir(istek, env, depo) {
  const b = bildirDogrula(await govdeOku(istek));
  const ipH = await ipAnahtari(env, istek);
  await sinirUygula(depo, [[`bildir:${ipH}`, SINIR.bildirIpGunluk]]);
  const bildiren = b.cihazAnahtari ? `u:${await uyeKodu(env.HMAC_SECRET, b.cihazAnahtari)}` : `ip:${ipH}`;
  const r = await depo("bildir", {
    id: b.kayit_id, bildiren, esik: GIZLEME_ESIGI, aninda: b.neden === "kisisel_veri",
  });
  if (r.durum === "yok") hata(404, "Kayıt bulunamadı.");
  let gizlemeHatasi = false;
  if (r.gizlendi) {
    try {
      await gizle(env, r.kayit, b.neden);
    } catch (e) {
      gizlemeHatasi = true;
      console.error("gizleme:", e?.githubDurum ? e.message : e?.name);
    }
    await onbellekSil(istek);
  }
  await onayGH(env).issueAc({
    baslik: bildirimBasligi(b),
    govde: bildirimGovdesi(b, { sayi: r.sayi, gizlendi: r.gizlendi, zatenGizli: r.zatenGizli, gizlemeHatasi }),
    etiketler: [ETIKET.bildirim],
  });
  return json({ durum: "alindi" }, 202);
}

// ---------- POST /v1/faydali ----------
async function faydali(istek, env, depo) {
  const { kayit_id, cihazAnahtari } = kayitVeCihazDogrula(await govdeOku(istek));
  const kod = await uyeKodu(env.HMAC_SECRET, cihazAnahtari);
  await sinirUygula(depo, [[`fay:${await ipAnahtari(env, istek)}`, SINIR.faydaliIpGunluk]]);
  const r = await depo("faydali", { id: kayit_id, uyeKodu: kod });
  if (r.durum === "yok") hata(404, "Kayıt bulunamadı.");
  await onbellekSil(istek);
  return json({ faydali: r.faydali, benim: r.benim });
}

// ---------- GET /v1/ais?bbox=minLat,minLon,maxLat,maxLon[&ornek=1] ----------
// Sağlayıcı tanımlı değilse 503 ais_kaynak_yok. ?ornek=1 → Bodrum çevresinde 20 sahte gemi (MMSI 999…).
// Canlı yolda: IP sınırı ve 0,5° karo önbelleği DO'da tek çağrıda; eksik karolar sağlayıcıdan tek istekle.
async function ais(istek, env, depo) {
  const url = new URL(istek.url);
  const b = aisBboxDogrula(url.searchParams.get("bbox"));
  if (b.hata) hata(400, b.hata);
  const simdi = Date.now();
  const ornek = url.searchParams.get("ornek") === "1";
  const saglayici = ornek ? null : aisSaglayicisi(env);
  if (!ornek && !saglayici)
    throw new IstekHatasi(503, "AIS veri kaynağı tanımlı değil", undefined, { kod: "ais_kaynak_yok" });
  const anahtarlar = ornek ? [] : karolar(b.bbox).map((k) => `${env.AIS_SAGLAYICI}:${k}`);
  const r = await depo("aisAl", {
    gun: gunDamgasi(), sayac: `ais:${await ipAnahtari(env, istek)}`, limit: SINIR.aisIpGunluk, anahtarlar, simdi,
  });
  if (!r.ok)
    throw new IstekHatasi(429, "Günlük sınıra ulaştınız. Lütfen yarın tekrar deneyin.", {
      "Retry-After": String(geceYarisinaSaniye()),
    });
  if (ornek) return json(aisYaniti(gemileriSec(ornekGemiler(simdi), b.bbox, simdi), "canli", simdi, "ornek (gerçek değil)"));

  const onek = `${env.AIS_SAGLAYICI}:`;
  const onbellek = {
    al: async () => Object.fromEntries(Object.entries(r.karolar).map(([k, v]) => [k.slice(onek.length), v])),
    koy: (k) => depo("aisKoy", {
      karolar: Object.fromEntries(Object.entries(k).map(([a, v]) => [onek + a, v])), bitis: simdi + KARO_SURE_MS,
    }),
  };
  let gemiler;
  try {
    gemiler = await onbellekliGemiler(saglayici, b.bbox, onbellek, simdi);
  } catch (e) {
    console.error("ais sağlayıcı:", e?.name);
    throw new IstekHatasi(502, "AIS verisi şu an alınamıyor. Lütfen biraz sonra tekrar deneyin.", undefined, { kod: "ais_kaynak_hatasi" });
  }
  return json(aisYaniti(gemiler, "canli", simdi, saglayici.kaynak));
}

// ---------- Yönetici uç noktaları (Authorization: Bearer <ADMIN_TOKEN>) ----------
function yoneticiMi(istek, env) {
  const beklenen = env.ADMIN_TOKEN || "";
  const gelen = (istek.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!beklenen || gelen.length !== beklenen.length) return false;
  let fark = 0;
  for (let i = 0; i < beklenen.length; i++) fark |= beklenen.charCodeAt(i) ^ gelen.charCodeAt(i);
  return fark === 0;
}

const idAl = (g) => {
  if (!g || typeof g.kayit_id !== "string" || !KAYIT_ID_RE.test(g.kayit_id)) hata(400, "kayit_id geçersiz.");
  return g.kayit_id;
};

async function yGeriYukle(istek, env, depo) {
  const id = idAl(await govdeOku(istek));
  const { kayit } = await depo("getir", { id });
  if (!kayit) hata(404, "Kayıt bulunamadı.");
  if (!kayit.gizli) hata(409, "Kayıt zaten yayında.");
  const onay = onayGH(env);
  const fotolar = [];
  for (const f of kayit.fotolar) {
    const b64 = await onay.dosyaBase64(`gizlenen/${id}/${dosyaAdi(f)}`);
    if (b64) fotolar.push({ yol: f, icerik: b64, kodlama: "base64" });
  }
  await yayinGH(env).dogrudanCommit({ mesaj: `Geri yüklendi: ${id}`, dosyalar: [kayitDosyasi(kayit), ...fotolar] });
  await onay.dogrudanCommit({ mesaj: `Geri yüklendi: ${id}`, dosyalar: gizliYollar(kayit).map((yol) => ({ yol, sil: true })) });
  const r = await depo("geriYukle", { id });
  await onbellekSil(istek);
  return json({ durum: "geri-yuklendi", kayit: apiKaydi(r.kayit, env.YAYIN_REPO) });
}

async function ySil(istek, env, depo) {
  const id = idAl(await govdeOku(istek));
  const { kayit } = await depo("getir", { id });
  if (!kayit) hata(404, "Kayıt bulunamadı.");
  await arsivdenKaldir(env, [kayit], `Yönetici sildi: ${id}`);
  await depo("yoneticiSil", { id });
  await onbellekSil(istek);
  return json({ durum: "silindi" });
}

async function yGizliler(_istek, env, depo) {
  const { kayitlar: liste } = await depo("listele", { gizliler: true });
  return json({ kayitlar: liste.map((k) => ({ id: k.id, koy_adi: k.koy_adi, olusturma: k.olusturma })) });
}

/** Eski akıştan kalan bir kaydı (ör. onay bekleyen PR) yeni yapıya aktarır. */
async function yIceAktar(istek, env, depo) {
  const g = await govdeOku(istek);
  const k = g?.kayit;
  if (!k || typeof k.uye_kodu !== "string" || !UYE_KODU_RE.test(k.uye_kodu)) hata(400, "kayit.uye_kodu geçersiz.");
  const fotolar = Array.isArray(g.fotolar) ? g.fotolar : [];
  const kayit = {
    id: k.id, lat: k.lat, lon: k.lon, koy_adi: k.koy_adi ?? null, derinlik_m: k.derinlik_m ?? null,
    dip: k.dip ?? [], tutuculuk: k.tutuculuk ?? null, notlar: k.notlar ?? "", tarih: k.tarih,
    fotolar: fotolar.map((f, i) => `foto/${k.id}-${i + 1}.${f.tur === "jpeg" ? "jpg" : "webp"}`),
    olusturma: k.olusturma, riza_surum: k.riza_surum, uye_kodu: k.uye_kodu, faydali: 0, gizli: false,
    denetlenemedi: true,
  };
  const sorunlar = kayitDosyasiDogrula(dosyaKaydi(kayit));
  if (sorunlar.length) hata(400, `Kayıt geçersiz: ${sorunlar.join("; ")}`);
  for (const f of fotolar) {
    const bayt = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
    const s = fotoSorunu(bayt, f.tur);
    if (s) hata(s.durum, s.hata);
  }
  await yayinGH(env).dogrudanCommit({
    mesaj: `İçe aktarıldı: ${kayit.id}`,
    dosyalar: [kayitDosyasi(kayit), ...fotolar.map((f, i) => ({ yol: kayit.fotolar[i], icerik: f.b64, kodlama: "base64" }))],
  });
  await depo("ekle", { kayit });
  await onbellekSil(istek);
  return json({ durum: "yayinda", kayit: apiKaydi(kayit, env.YAYIN_REPO) }, 201);
}

// ---------- Yönlendirme ----------
const YOLLAR = {
  "POST /v1/koy-kaydi": koyKaydi,
  "GET /v1/kayitlar": kayitlar,
  "POST /v1/kayit-sil": kayitSil,
  "POST /v1/sil": uyeSil,
  "POST /v1/bildir": bildir,
  "POST /v1/faydali": faydali,
  "GET /v1/ais": ais,
};
const YONETIM = {
  "POST /v1/yonetim/geri-yukle": yGeriYukle,
  "POST /v1/yonetim/sil": ySil,
  "GET /v1/yonetim/gizliler": yGizliler,
  "POST /v1/yonetim/ice-aktar": yIceAktar,
};

async function yonlendir(istek, env, ctx) {
  const { pathname } = new URL(istek.url);
  if (istek.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (pathname === "/v1/saglik") {
    if (istek.method !== "GET" && istek.method !== "HEAD") return hataYaniti(405, "Bu yöntem desteklenmiyor.");
    return json({ ok: true });
  }
  const anahtar = `${istek.method} ${pathname}`;
  let isleyici = YOLLAR[anahtar];
  if (!isleyici && YONETIM[anahtar]) {
    if (!yoneticiMi(istek, env)) return hataYaniti(401, "Yetkisiz.");
    isleyici = YONETIM[anahtar];
  }
  if (!isleyici) {
    const yolVar = [...Object.keys(YOLLAR), ...Object.keys(YONETIM)].some((k) => k.endsWith(` ${pathname}`));
    return yolVar ? hataYaniti(405, "Bu yöntem desteklenmiyor.") : hataYaniti(404, "Bulunamadı.");
  }
  ortamiDenetle(env);
  return isleyici(istek, env, depoIstemcisi(env), ctx);
}

export default {
  async fetch(istek, env, ctx) {
    try {
      return await yonlendir(istek, env, ctx);
    } catch (e) {
      if (e instanceof IstekHatasi) return hataYaniti(e.durum, e.message, e.basliklar, e.ekVeri);
      // Günlüğe kişisel veri yazılmaz: yalnızca hata türü / GitHub durum kodu.
      if (e && e.githubDurum) {
        console.error(e.message);
        return hataYaniti(502, "Veri merkezine şu an yazılamıyor. Lütfen daha sonra tekrar deneyin.");
      }
      console.error("beklenmeyen hata:", e && e.name, e && e.message);
      return hataYaniti(500, "Sunucu hatası. Lütfen daha sonra tekrar deneyin.");
    }
  },
};
