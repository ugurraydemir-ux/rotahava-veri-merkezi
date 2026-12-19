// AIS gemi izleme: GET /v1/ais sözleşmesi, kaynaktan bağımsız yardımcılar, sağlayıcı arayüzü,
// 0,5° karo önbelleği ve ?ornek=1 deneme verisi.
//
// Sağlayıcı arayüzü (REST yoklama için): SAGLAYICILAR[ad] = (env) => ({
//   kaynak: "atıf adı",                                   // yanıttaki "kaynak" alanı
//   async gemiler({minLat,minLon,maxLat,maxLon}) → [ham]   // ham: gemiKaydi() girdisi biçiminde nesneler
// })
// Etkin sağlayıcı env.AIS_SAGLAYICI ile seçilir (wrangler.toml [vars]); gizli anahtarı sağlayıcı kendisi okur.
// Henüz sağlayıcı yok: uç nokta 503 ais_kaynak_yok döner.

export const AIS_MAX_DERECE = 4; // bbox en fazla ~4°×4°
export const AIS_BAYAT_MS = 30 * 60 * 1000; // 30 dakikadan eski konum gösterilmez
export const AIS_MAX_GEMI = 1500;
// İzin verilen bölge: Ege, Türkiye Akdenizi, Marmara, Karadeniz (ve kıyıları).
export const AIS_BOLGE = { latMin: 30, latMax: 47.5, lonMin: 19, lonMax: 42 };

/** "minLat,minLon,maxLat,maxLon" → nesne. Geçersizse hata metni döner. */
export function aisBboxDogrula(metin) {
  if (typeof metin !== "string" || !metin) return { hata: "bbox gerekli: minLat,minLon,maxLat,maxLon" };
  const p = metin.split(",").map((x) => x.trim());
  if (p.length !== 4 || p.some((x) => !/^-?\d{1,3}(\.\d{1,7})?$/.test(x)))
    return { hata: "bbox biçimi: minLat,minLon,maxLat,maxLon (ondalık derece)" };
  const [minLat, minLon, maxLat, maxLon] = p.map(Number);
  if (minLat >= maxLat || minLon >= maxLon) return { hata: "bbox: min değerler max değerlerden küçük olmalı" };
  if (maxLat - minLat > AIS_MAX_DERECE || maxLon - minLon > AIS_MAX_DERECE)
    return { hata: `bbox en fazla ${AIS_MAX_DERECE}°×${AIS_MAX_DERECE}° olabilir` };
  const b = AIS_BOLGE;
  if (maxLat < b.latMin || minLat > b.latMax || maxLon < b.lonMin || minLon > b.lonMax)
    return { hata: "bbox hizmet bölgesinin (Ege, Akdeniz, Marmara, Karadeniz) dışında" };
  return { bbox: { minLat, minLon, maxLat, maxLon } };
}

/** AIS gemi tipi kodu (0–99) → uygulamadaki grup. */
export function tipGrubu(tip) {
  if (!Number.isInteger(tip)) return "diger";
  if (tip === 30) return "balikci";
  if (tip === 31 || tip === 32 || tip === 52) return "romorkor";
  if (tip === 36) return "yelkenli";
  if (tip === 37) return "gezi";
  if ((tip >= 40 && tip <= 49) || (tip >= 60 && tip <= 69)) return "yolcu";
  if (tip >= 70 && tip <= 79) return "kargo";
  if (tip >= 80 && tip <= 89) return "tanker";
  if ([33, 34, 35, 50, 51, 53, 54, 55, 58, 59].includes(tip)) return "hizmet";
  return "diger";
}

const sayiVeya = (v, min, max, yok) => (Number.isFinite(v) && v >= min && v <= max && v !== yok ? v : null);
const metinVeya = (v, max = 40) => {
  if (typeof v !== "string") return null;
  const s = v.replace(/@+$/g, "").replace(/[\u0000-\u001f]/g, "").trim(); // AIS dolgu "@" karakteri
  return s ? s.slice(0, max) : null;
};
const yuvarla = (v, b) => (v === null ? null : Math.round(v * 10 ** b) / 10 ** b);

/**
 * Ham alanlardan API gemi kaydı. AIS "yok" değerleri null olur:
 * sog 102.3, cog 360, heading 511, nav_durum 15, tip 0, boy/en 0.
 * Geçersiz MMSI veya konumda null döner.
 */
export function gemiKaydi(h) {
  const mmsi = Number(h.mmsi);
  if (!Number.isInteger(mmsi) || mmsi < 100000000 || mmsi > 999999999) return null;
  const lat = sayiVeya(h.lat, -90, 90, 91);
  const lon = sayiVeya(h.lon, -180, 180, 181);
  if (lat === null || lon === null || (lat === 0 && lon === 0)) return null;
  const zaman = new Date(h.son_gorulme);
  if (Number.isNaN(zaman.getTime())) return null;
  const tip = Number.isInteger(h.tip) && h.tip > 0 && h.tip < 100 ? h.tip : null;
  const imo = Number.isInteger(h.imo) && h.imo >= 1000000 && h.imo <= 9999999 ? h.imo : null;
  const boy = sayiVeya(h.boy, 1, 500, null);
  const en = sayiVeya(h.en, 1, 80, null);
  return {
    mmsi,
    ad: metinVeya(h.ad, 30),
    cagri: metinVeya(h.cagri, 10),
    imo,
    tip,
    tip_grubu: tipGrubu(tip),
    lat: yuvarla(lat, 5),
    lon: yuvarla(lon, 5),
    sog: yuvarla(sayiVeya(h.sog, 0, 102.2, null), 1),
    cog: yuvarla(sayiVeya(h.cog, 0, 359.9, null), 1),
    heading: sayiVeya(h.heading, 0, 359, null),
    nav_durum: Number.isInteger(h.nav_durum) && h.nav_durum >= 0 && h.nav_durum <= 14 ? h.nav_durum : null,
    boy,
    en,
    hedef: metinVeya(h.hedef, 30),
    eta: metinVeya(h.eta, 20),
    son_gorulme: zaman.toISOString(),
  };
}

/** Bbox içinde, 30 dakikadan taze gemiler; en yeniler önce, en fazla AIS_MAX_GEMI. */
export function gemileriSec(gemiler, bbox, simdi = Date.now()) {
  return gemiler
    .filter((g) => g && simdi - Date.parse(g.son_gorulme) <= AIS_BAYAT_MS &&
      g.lat >= bbox.minLat && g.lat <= bbox.maxLat && g.lon >= bbox.minLon && g.lon <= bbox.maxLon)
    .sort((a, b) => Date.parse(b.son_gorulme) - Date.parse(a.son_gorulme) || a.mmsi - b.mmsi)
    .slice(0, AIS_MAX_GEMI);
}

export const aisYaniti = (gemiler, durum, simdi, kaynak) => ({
  surum: 1, guncelleme: new Date(simdi).toISOString(), kaynak, durum, gemiler,
});

// ---------- ?ornek=1 deneme verisi (Bodrum çevresi, MMSI'ler 999 ile başlar: GERÇEK DEĞİL) ----------
// [mmsi, ad, çağrı, tip, lat, lon, sog, cog, nav_durum, boy, en, hedef]
const ORNEK = [
  [999000001, "ORNEK GULET DENIZ", "TCX001", 36, 37.0285, 27.4372, 0, null, 5, 24, 6, null],
  [999000002, "ORNEK GULET MAVI", "TCX002", 36, 37.0301, 27.4251, 0.1, 210, 1, 28, 7, null],
  [999000003, "ORNEK FERIBOT KOS", "TCX003", 60, 36.9650, 27.3600, 14.2, 228, 0, 45, 11, "KOS"],
  [999000004, "ORNEK YAT POYRAZ", "TCX004", 37, 37.0050, 27.5200, 6.4, 95, 0, 16, 5, "GOKOVA"],
  [999000005, "ORNEK YELKEN RUZGAR", "TCX005", 36, 36.9800, 27.2900, 5.8, 250, 8, 13, 4, "TURGUTREIS"],
  [999000006, "ORNEK KATAMARAN", "TCX006", 37, 37.0420, 27.3150, 0, null, 1, 14, 8, null],
  [999000007, "ORNEK BALIKCI REIS", null, 30, 37.0700, 27.2500, 3.1, 320, 7, 12, 4, null],
  [999000008, "ORNEK KARGO EGE", "TCX008", 70, 36.8200, 27.0500, 11.6, 300, 0, 120, 18, "IZMIR"],
  [999000009, "ORNEK TANKER AKDENIZ", "TCX009", 80, 36.7600, 27.6000, 10.2, 105, 0, 183, 32, "MERSIN"],
  [999000010, "ORNEK ROMORKOR", "TCX010", 52, 37.0330, 27.4300, 0, null, 5, 22, 8, null],
  [999000011, "ORNEK SAHIL GUVENLIK", "TCX011", 55, 37.0100, 27.3900, 18.5, 180, 0, 33, 7, null],
  [999000012, "ORNEK DENIZ OTOBUSU", "TCX012", 40, 37.0000, 27.2600, 22.0, 200, 0, 35, 9, "KOS"],
  [999000013, "ORNEK YELKEN LODOS", null, 36, 37.0850, 27.3700, 4.2, 5, 8, 11, 4, null],
  [999000014, "ORNEK GEZI TEKNESI", "TCX014", 37, 37.0250, 27.4600, 7.5, 140, 0, 18, 6, "KARAADA"],
  [999000015, "ORNEK PILOT", "TCX015", 50, 37.0310, 27.4180, 0, null, 5, 15, 5, null],
  [999000016, "ORNEK YOLCU GOKOVA", "TCX016", 60, 36.9900, 27.4800, 9.8, 120, 0, 30, 8, "DATCA"],
  [999000017, null, null, null, 37.0600, 27.5300, 2.0, 270, null, null, null, null],
  [999000018, "ORNEK KARGO MARMARA", "TCX018", 79, 36.7000, 27.3000, 12.4, 285, 0, 140, 22, "ISTANBUL"],
  [999000019, "ORNEK YELKEN IMBAT", "TCX019", 36, 37.0450, 27.4000, 0, null, 1, 12, 4, null],
  [999000020, "ORNEK YAT KARAYEL", "TCX020", 37, 36.9500, 27.4300, 15.0, 30, 0, 24, 6, "BODRUM"],
];

/** Deneme gemileri; hareket edenler zamanla rotaları boyunca ilerler (10 dakikalık döngü). */
export function ornekGemiler(simdi = Date.now()) {
  const dongu = (simdi % 600000) / 3600000; // saat cinsinden 0–1/6
  return ORNEK.map(([mmsi, ad, cagri, tip, lat, lon, sog, cog, nav, boy, en, hedef], i) => {
    let la = lat, lo = lon;
    if (sog > 0.5 && cog !== null) {
      const nm = sog * dongu;
      la += (nm / 60) * Math.cos((cog * Math.PI) / 180);
      lo += (nm / 60) * Math.sin((cog * Math.PI) / 180) / Math.cos((lat * Math.PI) / 180);
    }
    return gemiKaydi({
      mmsi, ad, cagri, imo: null, tip, lat: la, lon: lo, sog, cog, heading: cog === null ? null : Math.round(cog),
      nav_durum: nav, boy, en, hedef, eta: hedef ? "12-20 18:00" : null,
      son_gorulme: new Date(simdi - (i % 7) * 20000).toISOString(),
    });
  });
}

// ---------- Sağlayıcı kaydı ----------
export const SAGLAYICILAR = {};
export function aisSaglayicisi(env) {
  const f = env.AIS_SAGLAYICI && Object.hasOwn(SAGLAYICILAR, env.AIS_SAGLAYICI) ? SAGLAYICILAR[env.AIS_SAGLAYICI] : null;
  return f ? f(env) : null;
}

// ---------- 0,5° karo önbelleği (ücretli sağlayıcı kredisini korur) ----------
export const KARO = 0.5;
export const KARO_SURE_MS = 60 * 1000;
const kat = (v) => Math.round(v * 1000) / 1000;

/** Bbox'ı örten hizalı 0,5° karoların anahtarları ("lat:lon", karonun güneybatı köşesi). */
export function karolar(b) {
  const a = [];
  for (let la = Math.floor(b.minLat / KARO) * KARO; la < b.maxLat; la = kat(la + KARO))
    for (let lo = Math.floor(b.minLon / KARO) * KARO; lo < b.maxLon; lo = kat(lo + KARO)) a.push(`${kat(la)}:${kat(lo)}`);
  return a;
}
const karoOf = (g) => `${kat(Math.floor(g.lat / KARO) * KARO)}:${kat(Math.floor(g.lon / KARO) * KARO)}`;

/** Karo anahtarlarını örten tek dikdörtgen (eksik karolar tek istekte çekilir). */
export function karoKutusu(anahtarlar) {
  const n = anahtarlar.map((k) => k.split(":").map(Number));
  return {
    minLat: Math.min(...n.map(([a]) => a)), minLon: Math.min(...n.map(([, o]) => o)),
    maxLat: kat(Math.max(...n.map(([a]) => a)) + KARO), maxLon: kat(Math.max(...n.map(([, o]) => o)) + KARO),
  };
}

/**
 * Önbellekli getirme. onbellek: { al(anahtarlar) → {anahtar: gemiler[]}, koy({anahtar: gemiler[]}) }.
 * Eksik karolar sağlayıcıdan TEK istekle alınır; gelen gemiler karolara dağıtılır (boş karolar da saklanır).
 */
export async function onbellekliGemiler(saglayici, bbox, onbellek, simdi = Date.now()) {
  const anahtarlar = karolar(bbox);
  const var_ = (await onbellek.al(anahtarlar)) || {};
  const eksik = anahtarlar.filter((k) => !var_[k]);
  if (eksik.length) {
    const ham = await saglayici.gemiler(karoKutusu(eksik));
    const yeni = Object.fromEntries(eksik.map((k) => [k, []]));
    for (const h of ham || []) {
      const g = gemiKaydi(h);
      if (g && yeni[karoOf(g)]) yeni[karoOf(g)].push(g);
    }
    await onbellek.koy(yeni);
    Object.assign(var_, yeni);
  }
  const enYeni = new Map();
  for (const k of anahtarlar)
    for (const g of var_[k] || []) {
      const o = enYeni.get(g.mmsi);
      if (!o || Date.parse(g.son_gorulme) > Date.parse(o.son_gorulme)) enYeni.set(g.mmsi, g);
    }
  return gemileriSec([...enYeni.values()], bbox, simdi);
}
