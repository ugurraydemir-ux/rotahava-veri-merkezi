// RotaHava Veri Merkezi — Cloudflare Worker (v2: anında yayın, onay yok)
// Canlı veri: Durable Object (VeriDeposu). Açık arşiv: fotoğraf ve kayıt dosyaları doğrudan
// açık deponun main dalına commit'lenir. Gizlenen kayıtlar gizli depoya (gizlenen/<id>/) taşınır.
// KVKK: cihaz_anahtari ve IP hiçbir yere yazılmaz; uye_kodu (16 hex) asla dışarı verilmez.
import {
  koyKaydiDogrula, silDogrula, bildirDogrula, kayitVeCihazDogrula, tasiDogrula, IstekHatasi,
} from "./dogrulama.js";
import { uyeKodu, acikUyeKodu, ipOzeti, gunDamgasi, tarihDamgasi, kayitIdUret, geceYarisinaSaniye } from "./kimlik.js";
import { GitHub } from "./github.js";
import { gonderiDenetle } from "./moderasyon.js";
import { VeriDeposu, depoIstemcisi } from "./depo.js";
import { bildirimBasligi, bildirimGovdesi } from "./pr-govde.js";
import {
  aisBboxDogrula, sorguKutusu, kutuAnahtari, gemiKaydi, gemileriSec, aisYaniti, atiflarBul, izSadelestir,
  mmsiDogrula, metinVeya, ornekGemiler, ornekIz, SAGLAYICILAR, saglayiciAdi, AIS_MAX_GEMI,
} from "./ais.js";
import { KaynakYokHatasi } from "./openwaters.js";
import { imzaDenetle, NONCE_TTL_MS } from "./imza.js";
import { konumIsle, KonumDeposu } from "./konum.js";
import { fotoSorunu } from "../../scripts/lib/gorsel.js";
import {
  icKayitOlustur, dosyaKaydi, apiKaydi, kayitYolu, kayitDosyasiDogrula,
} from "../../scripts/lib/kayit.js";
import {
  MAX_GOVDE_BAYT, SINIR, ETIKET, GIZLEME_ESIGI, KAYIT_ID_RE, UYE_KODU_RE, MAX_LISTE,
} from "../../scripts/lib/sabitler.js";

export { VeriDeposu, KonumDeposu };

// CORS: yalnız izinli kökenler (yerel geliştirme + IZINLI_KOKENLER). Mobil uygulama Origin göndermez.
const CORS = {
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-RH-Zaman, X-RH-Nonce, X-RH-Imza, X-RH-Acik",
  "Access-Control-Max-Age": "86400",
};

const YEREL_KOKEN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;
export function kokenIzinli(koken, env) {
  if (!koken || koken.length > 200) return false;
  if (YEREL_KOKEN_RE.test(koken)) return true;
  return String(env?.IZINLI_KOKENLER || "").split(",").map((s) => s.trim()).filter(Boolean).includes(koken);
}

// Tüm yanıtlara eklenen güvenlik başlıkları (API yalnız JSON döndürür; HTML yok).
const GUVENLIK = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
};

function sertlestir(y, istek, env) {
  const r = new Response(y.body, y);
  for (const [a, d] of Object.entries(GUVENLIK)) r.headers.set(a, d);
  r.headers.delete("Access-Control-Allow-Origin");
  const koken = istek.headers.get("Origin");
  if (kokenIzinli(koken, env)) r.headers.set("Access-Control-Allow-Origin", koken);
  r.headers.append("Vary", "Origin");
  return r;
}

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

async function hizDenetle(istek, env, sinir) {
  const b = sinir ?? (istek.method === "POST" ? env.YAZMA_HIZ : env.OKUMA_HIZ);
  if (!b || typeof b.limit !== "function") return;
  let sonuc;
  try {
    sonuc = await b.limit({ key: await ipAnahtari(env, istek) });
  } catch (e) {
    console.error("hiz siniri:", e?.name, e?.message);
    return; // sınır hizmeti yanıt vermezse günlük DO sayaçları yine korur
  }
  if (!sonuc.success) throw new IstekHatasi(429, "Çok fazla istek. Lütfen biraz bekleyin.", { "Retry-After": "60" });
}

/** Dakikalık kayan pencere sınırı ile DO istemcisi (sayaç ilk DO çağrısında denetlenir). */
async function sinirliDepo(istek, env) {
  const yazma = istek.method === "POST";
  return depoIstemcisi(env, {
    anahtar: `${yazma ? "w" : "r"}:${await ipAnahtari(env, istek)}`,
    limit: yazma ? SINIR.dakikaYazma : SINIR.dakikaOkuma,
  });
}

// ---------- İmzalı yazma istekleri (docs/imza.md) ----------
// IMZA_ZORUNLU != "true": yalnız günlüğe yazılır (eski APK'lar çalışır). "true": imzasız/geçersiz → 401.
async function imzaAsamasi(istek, env, depo, kutu) {
  const beyan = Number(istek.headers.get("Content-Length") || 0);
  if (beyan > MAX_GOVDE_BAYT) hata(413, "İstek çok büyük.");
  const bayt = new Uint8Array(await istek.arrayBuffer());
  if (bayt.byteLength > MAX_GOVDE_BAYT) hata(413, "İstek çok büyük.");
  let cihaz = null;
  try {
    const g = JSON.parse(new TextDecoder().decode(bayt));
    if (typeof g?.cihaz_anahtari === "string" && /^[0-9a-fA-F]{64}$/.test(g.cihaz_anahtari)) cihaz = g.cihaz_anahtari.toLowerCase();
  } catch {
    /* bozuk JSON: işleyici 400 döndürür */
  }
  const h = istek.headers;
  const simdi = Date.now();
  const yol = new URL(istek.url).pathname;
  const tasima = yol === "/v1/anahtar-tasi";
  let s = await imzaDenetle({
    yontem: istek.method, yol,
    zaman: h.get("X-RH-Zaman"), nonce: h.get("X-RH-Nonce"), imza: h.get("X-RH-Imza"), acik: h.get("X-RH-Acik"),
    govdeBayt: bayt, simdi,
  });
  if (s.durum === "gecerli" && !(await depo("nonce", { nonce: s.nonce, simdi, ttlMs: NONCE_TTL_MS })).yeni)
    s = { durum: "gecersiz", neden: "nonce_tekrar" };
  kutu.imza = s.neden ? `${s.durum}:${s.neden}` : s.durum;
  console.log("imza:", kutu.imza);
  try {
    await depo("imzaSay", { gun: gunDamgasi(), anahtar: `${kutu.imza}|${yol}` });
  } catch {
    /* istatistik yazılamazsa istek yine işlenir */
  }
  const zorunlu = String(env.IMZA_ZORUNLU).toLowerCase() === "true";
  const gecersiz = () => new IstekHatasi(401, "İstek imzası geçersiz.", undefined, { kod: "imza_gecersiz", neden: s.neden });
  const gerekli = () => new IstekHatasi(401, "İstek imzası gerekli. Lütfen uygulamayı güncelleyin.", undefined, { kod: "imza_gerekli" });
  if (tasima) {
    // Taşıma her kipte yeni anahtarla imzalı olmalı; eski anahtar gövdede yalnız bu kez gelir.
    if (s.durum === "gecersiz") throw gecersiz();
    if (s.durum === "yok") throw gerekli();
  } else {
    // Açık anahtarlı istek gizli anahtarı göndermemeli (sızıntı ve kimlik karışıklığı).
    if (s.durum !== "yok" && cihaz) hata(400, "İmzalı istekte cihaz_anahtari gönderilmez.");
    if (s.durum === "gecersiz") throw gecersiz(); // açık anahtar doğrulanmadan kimlik kabul edilmez (her kipte)
    if (zorunlu && cihaz) throw new IstekHatasi(401, "Eski anahtar yöntemi kapatıldı. Lütfen uygulamayı güncelleyin.", undefined, { kod: "imza_gerekli" });
  }
  const yeni = new Request(istek.url, { method: istek.method, headers: istek.headers, body: bayt });
  if (s.durum === "gecerli") KIMLIK.set(yeni, { acikKod: await acikUyeKodu(env.HMAC_SECRET, s.acik) });
  return yeni;
}

// İstek başına doğrulanmış kimlik (imza aşaması → işleyici).
const KIMLIK = new WeakMap();

/** Üye kodu: imzalıysa açık anahtardan; değilse (eski APK) cihaz_anahtari'ndan. Taşınmış eski anahtar reddedilir. */
async function uyeKimligi(istek, env, depo, cihazAnahtari, { istege = false } = {}) {
  const k = KIMLIK.get(istek);
  if (k?.acikKod) return k.acikKod;
  if (!cihazAnahtari) {
    if (istege) return null;
    hata(400, "cihaz_anahtari veya istek imzası gerekli.");
  }
  const kod = await uyeKodu(env.HMAC_SECRET, cihazAnahtari);
  if ((await depo("tasinmaDurumu", { eski: kod })).yeni)
    throw new IstekHatasi(401, "Bu cihaz anahtarı yeni imza anahtarına taşındı. Lütfen uygulamayı güncelleyin.", undefined, { kod: "anahtar_tasindi" });
  return kod;
}

// ---------- POST /v1/anahtar-tasi (bir kez: eski cihaz_anahtari → açık anahtar) ----------
async function anahtarTasi(istek, env, depo) {
  const { cihazAnahtari } = tasiDogrula(await govdeOku(istek));
  const yeni = KIMLIK.get(istek)?.acikKod;
  if (!yeni) hata(401, "İstek imzası gerekli.");
  await sinirUygula(depo, [[`tasi:${await ipAnahtari(env, istek)}`, SINIR.tasiIpGunluk]]);
  const eski = await uyeKodu(env.HMAC_SECRET, cihazAnahtari);
  const r = await depo("anahtarTasi", { eski, yeni });
  if (r.durum === "baska") hata(409, "Bu cihaz anahtarı başka bir imza anahtarına taşınmış.");
  await depo("imzaSay", { gun: gunDamgasi(), anahtar: r.zaten ? "tasima_tekrar" : "tasima_ok" });
  await onbellekSil(istek);
  return json({ durum: "tasindi", adet: r.adet });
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
  const kod = await uyeKimligi(istek, env, depo, cihazAnahtari);
  const ipH = await ipAnahtari(env, istek);
  await sinirUygula(depo, [[`ip:${ipH}`, SINIR.ipGunluk], [`u:${kod}`, SINIR.uyeGunluk], ["toplam", SINIR.toplamGunluk]]);
  if ((await depo("kota", {})).dolu) hata(507, "Veri merkezi kapasitesi doldu. Lütfen daha sonra tekrar deneyin.");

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
    .slice(0, MAX_LISTE)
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
  const kod = await uyeKimligi(istek, env, depo, cihazAnahtari);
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
  const kod = await uyeKimligi(istek, env, depo, cihazAnahtari);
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
  const kod = await uyeKimligi(istek, env, depo, b.cihazAnahtari, { istege: true });
  await sinirUygula(depo, [[`bildir:${ipH}`, SINIR.bildirIpGunluk], ...(kod ? [[`bu:${kod}`, SINIR.bildirUyeGunluk]] : [])]);
  // Farklı bildiren: hem üye kodu hem (günlük) IP özeti farklı olmalı; tek IP'den çok cihaz anahtarı sayılmaz.
  const bildiren = { u: kod, i: ipH };
  // Kişisel veri bildirimi kaydı hemen gizler; bir kişi bununla arşivi boşaltamasın: sınırdan sonrası olağan eşiğe girer.
  const aninda = b.neden === "kisisel_veri" && (await depo("sinir", {
    gun: gunDamgasi(), sayaclar: [[`ani:${ipH}`, SINIR.anindaIpGunluk], ["ani:toplam", SINIR.anindaToplamGunluk]],
  })).ok;
  const r = await depo("bildir", {
    id: b.kayit_id, bildiren, esik: GIZLEME_ESIGI, aninda,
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
  const kod = await uyeKimligi(istek, env, depo, cihazAnahtari);
  await sinirUygula(depo, [[`fay:${await ipAnahtari(env, istek)}`, SINIR.faydaliIpGunluk], [`fu:${kod}`, SINIR.faydaliUyeGunluk]]);
  const r = await depo("faydali", { id: kayit_id, uyeKodu: kod });
  if (r.durum === "yok") hata(404, "Kayıt bulunamadı.");
  await onbellekSil(istek);
  return json({ faydali: r.faydali, benim: r.benim });
}

// ---------- AIS (/v1/ais, /v1/ais/gemi/{mmsi}, /v1/ais/iz/{mmsi}, /v1/ais/ara) ----------
// Ortak katman: IP sınırı, paylaşılan önbellek (DO belleği), kaynak bütçesi, anahtar yönetimi.
// ?ornek=1 → Bodrum çevresinde 20 sahte gemi (MMSI 999…). Sağlayıcı yoksa 503 ais_kaynak_yok.
const AIS_KAYNAK_YOK = () =>
  new IstekHatasi(503, "AIS veri kaynağı tanımlı değil", undefined, { kod: "ais_kaynak_yok" });
const haricKaynaklar = (env) => new Set(String(env.AIS_HARIC_KAYNAKLAR || "").split(",").map((s) => s.trim()).filter(Boolean));

async function aisKatmani(istek, env, depo, { anahtar, ttlMs, kaynaktan }) {
  const simdi = Date.now();
  const ad = saglayiciAdi(env);
  if (!ad) throw AIS_KAYNAK_YOK();
  const r = await depo("aisAl", {
    gun: gunDamgasi(), sayac: `ais:${await ipAnahtari(env, istek)}`, limit: SINIR.aisIpGunluk,
    anahtar: `${ad}:${anahtar}`, simdi, ttlMs,
  });
  if (!r.ok)
    throw new IstekHatasi(429, "Günlük sınıra ulaştınız. Lütfen yarın tekrar deneyin.", {
      "Retry-After": String(geceYarisinaSaniye()),
    });
  if (r.taze) return r.taze;
  if (!r.butce) {
    if (r.eski) return r.eski;
    throw new IstekHatasi(429, "AIS kaynağı şu an yoğun. Lütfen birkaç saniye sonra tekrar deneyin.", { "Retry-After": "10" });
  }
  const saglayici = SAGLAYICILAR[ad]({
    env, token: r.token || env.OPENWATERS_TOKEN || null,
    tokenKoy: (token) => depo("owTokenKoy", { token }),
  });
  let veri;
  try {
    veri = await kaynaktan(saglayici, simdi);
  } catch (e) {
    if (e instanceof KaynakYokHatasi) throw AIS_KAYNAK_YOK();
    console.error("ais kaynak:", e?.owDurum || e?.name);
    if (r.eski) return r.eski;
    throw new IstekHatasi(502, "AIS verisi şu an alınamıyor. Lütfen biraz sonra tekrar deneyin.", undefined, { kod: "ais_kaynak_hatasi" });
  }
  await depo("aisKoy", { anahtar: `${ad}:${anahtar}`, veri, zaman: simdi });
  return { zaman: simdi, veri };
}

const izinli = (env) => {
  const h = haricKaynaklar(env);
  return (g) => g && !h.has(g.kaynak);
};

async function ais(istek, env, depo) {
  const url = new URL(istek.url);
  const b = aisBboxDogrula(url.searchParams.get("bbox"));
  if (b.hata) hata(400, b.hata);
  if (url.searchParams.get("ornek") === "1") {
    const simdi = Date.now();
    return json(aisYaniti(gemileriSec(ornekGemiler(simdi), b.bbox, simdi), { simdi, kaynak: "ornek (gerçek değil)", atiflar: ["Örnek veri (gerçek değil)"] }));
  }
  const { kutu, kirpildi } = sorguKutusu(b.bbox);
  const { zaman, veri } = await aisKatmani(istek, env, depo, {
    anahtar: `v:${kutuAnahtari(kutu)}`, ttlMs: 50_000,
    kaynaktan: async (s) => {
      const d = await s.gemiler(kutu);
      return { kaynak: s.kaynak, kesildi: d.kesildi, gemiler: d.ham.map(gemiKaydi).filter(izinli(env)) };
    },
  });
  const sec = gemileriSec(veri.gemiler, b.bbox, Date.now());
  return json(aisYaniti(sec, {
    simdi: zaman, kaynak: veri.kaynak, atiflar: atiflarBul(new Set(sec.map((g) => g.kaynak))),
    kesildi: kirpildi || b.bolgeyeKirpildi || veri.kesildi || sec.length >= AIS_MAX_GEMI,
  }));
}

async function aisGemi(istek, env, depo, mmsiMetin) {
  const mmsi = mmsiDogrula(mmsiMetin);
  if (!mmsi) hata(400, "MMSI 9 haneli olmalı.");
  if (new URL(istek.url).searchParams.get("ornek") === "1") {
    const g = ornekGemiler().find((x) => x.mmsi === mmsi);
    if (!g) hata(404, "Gemi bulunamadı.");
    return json({ surum: 1, kaynak: "ornek (gerçek değil)", atiflar: ["Örnek veri (gerçek değil)"],
      gemi: { ...g, bayrak: "TR", draft: null, yakin: "Bodrum, Türkiye", ilk_gorulme: null, sinif: "A" } });
  }
  const { veri } = await aisKatmani(istek, env, depo, {
    anahtar: `g:${mmsi}`, ttlMs: 20_000,
    kaynaktan: async (s) => {
      const d = await s.gemi(mmsi);
      const g = d && gemiKaydi(d.ham);
      if (!g || !izinli(env)(g)) return { kaynak: s.kaynak, gemi: null };
      return { kaynak: s.kaynak, atiflar: atiflarBul(new Set([g.kaynak])), gemi: { ...g, ...d.ek } };
    },
  });
  if (!veri.gemi) hata(404, "Gemi bulunamadı.");
  return json({ surum: 1, kaynak: veri.kaynak, atiflar: veri.atiflar, gemi: veri.gemi });
}

async function aisIz(istek, env, depo, mmsiMetin) {
  const mmsi = mmsiDogrula(mmsiMetin);
  if (!mmsi) hata(400, "MMSI 9 haneli olmalı.");
  if (new URL(istek.url).searchParams.get("ornek") === "1") {
    const n = ornekIz(mmsi);
    if (!n) hata(404, "Gemi bulunamadı.");
    return json({ surum: 1, mmsi, kaynak: "ornek (gerçek değil)", atiflar: ["Örnek veri (gerçek değil)"], kesildi: false, noktalar: n });
  }
  const { veri } = await aisKatmani(istek, env, depo, {
    anahtar: `i:${mmsi}`, ttlMs: 60_000,
    kaynaktan: async (s, simdi) => {
      const d = await s.iz(mmsi, { from: new Date(simdi - 24 * 3600_000).toISOString().replace(/\.\d+Z$/, "Z"), to: new Date(simdi).toISOString().replace(/\.\d+Z$/, "Z") });
      if (!d || haricKaynaklar(env).size && d.kaynaklar.length && d.kaynaklar.every((k) => haricKaynaklar(env).has(k)))
        return { kaynak: s.kaynak, noktalar: null };
      const noktalar = izSadelestir(d.noktalar);
      return { kaynak: s.kaynak, atiflar: atiflarBul(d.kaynaklar), kesildi: d.kesildi || noktalar.length < d.noktalar.length, noktalar };
    },
  });
  if (!veri.noktalar) hata(404, "Bu gemi için iz bulunamadı.");
  return json({ surum: 1, mmsi, kaynak: veri.kaynak, atiflar: veri.atiflar, kesildi: veri.kesildi, noktalar: veri.noktalar });
}

async function aisAra(istek, env, depo) {
  const url = new URL(istek.url);
  const q = metinVeya(url.searchParams.get("q") || "", 40);
  if (!q || q.length < 2) hata(400, "Arama en az 2 karakter olmalı.");
  let around = null;
  const a = url.searchParams.get("around");
  if (a) {
    const [lat, lon] = a.split(",").map(Number);
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || a.split(",").length !== 2) hata(400, "around biçimi: lat,lon");
    around = { lat: Math.round(lat * 10) / 10, lon: Math.round(lon * 10) / 10 }; // önbellek için 0,1°
  }
  const sonuc = (h) => {
    const g = gemiKaydi(h);
    return g && { mmsi: g.mmsi, ad: g.ad, tip: g.tip, tip_grubu: g.tip_grubu, lat: g.lat, lon: g.lon,
      yakin: metinVeya(h.yakin, 60), son_gorulme: g.son_gorulme, kaynak: g.kaynak };
  };
  if (url.searchParams.get("ornek") === "1") {
    const k = q.toLocaleUpperCase("tr");
    const s = ornekGemiler().filter((g) => (g.ad || "").includes(k) || String(g.mmsi).startsWith(q)).map((g) => sonuc({ ...g, nav_durum: g.nav_durum, son_gorulme: g.son_gorulme, yakin: "Bodrum, Türkiye" }));
    return json({ surum: 1, kaynak: "ornek (gerçek değil)", atiflar: ["Örnek veri (gerçek değil)"], sonuclar: s.slice(0, 50) });
  }
  const { veri } = await aisKatmani(istek, env, depo, {
    anahtar: `a:${q.toLowerCase()}:${around ? `${around.lat},${around.lon}` : ""}`, ttlMs: 30_000,
    kaynaktan: async (s) => {
      const d = await s.ara(q, around);
      const sonuclar = d.ham.map(sonuc).filter(izinli(env)).slice(0, 50);
      return { kaynak: s.kaynak, atiflar: atiflarBul(new Set(sonuclar.map((x) => x.kaynak))), sonuclar };
    },
  });
  return json({ surum: 1, kaynak: veri.kaynak, atiflar: veri.atiflar, sonuclar: veri.sonuclar });
}

// ---------- Mağaza inceleme kodu ----------
// Google/Apple inceleme ekibi ücretli bölümleri ödemeden görebilsin diye (Play Console "Oturum açma bilgileri").
// Kod yalnız Cloudflare gizlisinde (INCELEME_KODU) durur; gizli silinince uç nokta kapanır (404).
export const INCELEME_GUN = 30;
async function inceleme(istek, env, depo) {
  const beklenen = env.INCELEME_KODU || "";
  if (beklenen.length < 16) hata(404, "Bulunamadı.");
  const g = await govdeOku(istek);
  const kod = typeof g?.kod === "string" ? g.kod.trim() : "";
  if (!kod || kod.length > 64) hata(400, "Kod geçersiz.");
  const gun = gunDamgasi();
  const sayac = `ik:${await ipAnahtari(env, istek)}`;
  if ((await depo("sinirOku", { gun, anahtar: sayac })).sayi >= SINIR.incelemeHataIpGunluk) hata(429, "Çok fazla hatalı deneme.");
  if (!(await esitMi(beklenen, kod))) {
    await sinirUygula(depo, [[sayac, SINIR.incelemeHataIpGunluk]]);
    hata(403, "Kod geçersiz.");
  }
  return json({ gecerli: true, katman: "premium", bitis: new Date(Date.now() + INCELEME_GUN * 864e5).toISOString() });
}

// ---------- Yönetici uç noktaları (Authorization: Bearer <ADMIN_TOKEN>) ----------
// Karşılaştırma iki SHA-256 özeti üzerinde sabit sürede yapılır (uzunluk da sızmaz).
const ozet = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
async function esitMi(x, y) {
  const [a, b] = await Promise.all([ozet(x), ozet(y)]);
  let fark = 0;
  for (let i = 0; i < a.length; i++) fark |= a[i] ^ b[i];
  return fark === 0;
}
export async function yoneticiMi(istek, env) {
  const beklenen = env.ADMIN_TOKEN || "";
  const baslik = istek.headers.get("Authorization") || "";
  if (beklenen.length < 32 || !/^Bearer\s+/i.test(baslik)) return false;
  return esitMi(beklenen, baslik.replace(/^Bearer\s+/i, ""));
}

/** Yanlış anahtar denemeleri IP özeti başına günde SINIR.yoneticiHataIpGunluk ile sınırlı. */
async function yoneticiDenetle(istek, env, depo) {
  const sayac = `yh:${await ipAnahtari(env, istek)}`;
  const { sayi } = await depo("sinirOku", { gun: gunDamgasi(), anahtar: sayac });
  if (sayi >= SINIR.yoneticiHataIpGunluk) hata(429, "Çok fazla hatalı deneme.");
  if (await yoneticiMi(istek, env)) return;
  await sinirUygula(depo, [[sayac, SINIR.yoneticiHataIpGunluk]]);
  hata(401, "Yetkisiz.");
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
  "POST /v1/anahtar-tasi": anahtarTasi,
  "POST /v1/inceleme": inceleme,
  "GET /v1/ais": ais,
  "GET /v1/ais/ara": aisAra,
};
const YONETIM = {
  "POST /v1/yonetim/geri-yukle": yGeriYukle,
  "POST /v1/yonetim/sil": ySil,
  "GET /v1/yonetim/gizliler": yGizliler,
  "GET /v1/yonetim/imza-durumu": async (_i, _e, depo) => json(await depo("imzaIstatistik", {})),
  "POST /v1/yonetim/ice-aktar": yIceAktar,
  "GET /v1/yonetim/konum-bildirimleri": async (_i, env) =>
    json(await (await env.KONUM.get(env.KONUM.idFromName("ana")).fetch("https://konum/rpc", { method: "POST", body: '{"islem":"bildirimler"}' })).json()),
};

async function yonlendir(istek, env, ctx, kutu = {}) {
  const { pathname } = new URL(istek.url);
  if (istek.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (pathname === "/v1/saglik") {
    if (istek.method !== "GET" && istek.method !== "HEAD") return hataYaniti(405, "Bu yöntem desteklenmiyor.");
    return json({ ok: true });
  }
  const aisM = /^\/v1\/ais\/(gemi|iz)\/([^/]+)$/.exec(pathname);
  if (aisM) {
    if (istek.method !== "GET") return hataYaniti(405, "Bu yöntem desteklenmiyor.");
    ortamiDenetle(env);
    await hizDenetle(istek, env);
    return (aisM[1] === "gemi" ? aisGemi : aisIz)(istek, env, await sinirliDepo(istek, env), aisM[2]);
  }
  if (/^\/v1\/(konum(-sil|-liste|-bildir)?|grup-(kur|katil|ayril|cikar|resim|resim-yukle))$/.test(pathname)) {
    if (istek.method !== "POST") return hataYaniti(405, "Bu yöntem desteklenmiyor.");
    // Marina Wi-Fi'sindeki birçok tekne aynı IP'den gelir: okuma sınırı (dakikada 300) uygulanır.
    await hizDenetle(istek, env, env.OKUMA_HIZ);
    return konumIsle(istek, env, pathname, json);
  }
  const anahtar = `${istek.method} ${pathname}`;
  let isleyici = YOLLAR[anahtar];
  if (!isleyici && YONETIM[anahtar]) {
    ortamiDenetle(env);
    await yoneticiDenetle(istek, env, depoIstemcisi(env));
    isleyici = YONETIM[anahtar];
  }
  if (!isleyici) {
    const yolVar = [...Object.keys(YOLLAR), ...Object.keys(YONETIM)].some((k) => k.endsWith(` ${pathname}`));
    return yolVar ? hataYaniti(405, "Bu yöntem desteklenmiyor.") : hataYaniti(404, "Bulunamadı.");
  }
  ortamiDenetle(env);
  await hizDenetle(istek, env);
  const depo = YONETIM[anahtar] ? depoIstemcisi(env) : await sinirliDepo(istek, env);
  if (istek.method === "POST" && YOLLAR[anahtar]) istek = await imzaAsamasi(istek, env, depo, kutu);
  return isleyici(istek, env, depo, ctx);
}

export default {
  async fetch(istek, env, ctx) {
    const kutu = {};
    const y = sertlestir(await isle(istek, env, ctx, kutu), istek, env);
    if (kutu.imza) y.headers.set("X-RH-Imza-Durum", kutu.imza);
    return y;
  },
};

async function isle(istek, env, ctx, kutu) {
    try {
      return await yonlendir(istek, env, ctx, kutu);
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
}
