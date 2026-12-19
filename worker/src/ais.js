// AIS gemi izleme: /v1/ais sözleşmesi, kaynaktan bağımsız yardımcılar, sağlayıcı arayüzü ve ?ornek=1 deneme verisi.
//
// Sağlayıcı arayüzü: SAGLAYICILAR[ad] = (baglam) => ({
//   kaynak: "Open Waters AIS",
//   async gemiler(kutu)        → { ham: [...], kesildi: bool, kaynaklar: [slug] }
//   async gemi(mmsi)           → { ham, ek: {...}, kaynaklar } | null
//   async iz(mmsi, {from,to})  → { noktalar: [[lat,lon,iso|null,sog|null]], kesildi, kaynaklar } | null
//   async ara(q, around)       → { ham: [...], kaynaklar }
// })
// baglam: { env, token, tokenKoy(token) }. "ham" nesneleri gemiKaydi() girdisi biçimindedir.
// Etkin sağlayıcı env.AIS_SAGLAYICI ile seçilir (wrangler.toml [vars]).

export const AIS_BAYAT_MS = 30 * 60 * 1000; // 30 dakikadan eski konum gösterilmez
export const AIS_MAX_GEMI = 1500;
export const AIS_ALAN_SINIRI = 390; // derece²; Open Waters kişisel sınırı 400 (pay bırakıldı)
export const AIS_IZGARA = 0.25; // önbellek isabeti için kutu bu ızgaraya yuvarlanır
export const AIS_YENILE_SN = 60;
export const IZ_MAX_NOKTA = 300;
// Hizmet bölgesi: Ege, Türkiye Akdenizi, Marmara, Karadeniz (ve kıyıları). Daha büyük görünüm buraya kırpılır.
export const AIS_BOLGE = { latMin: 30, latMax: 47.5, lonMin: 19, lonMax: 42 };

// Kaynak (record "source") → atıf metni. Bilinmeyen kaynaklar gönüllü veri tabanı sayılır.
export const ATIF = {
  _gonullu: "Contains information from the Open Waters AIS volunteer database, available under the Open Database License (ODbL) 1.0",
  kystverket: "Contains data under the Norwegian Licence for Open Government Data (NLOD) 2.0, distributed by the Norwegian Coastal Administration",
  barentswatch: "Data delivered by BarentsWatch; AIS data from the Norwegian Coastal Administration under NLOD 2.0",
  digitraffic: "Source: Fintraffic / digitraffic.fi (CC BY 4.0)",
  aishub: "Data: AISHub contributors",
  aisstream: "aisstream.io",
};
export function atiflarBul(kaynaklar) {
  const s = new Set();
  for (const k of kaynaklar) s.add(Object.hasOwn(ATIF, k) && k !== "_gonullu" ? ATIF[k] : ATIF._gonullu);
  return ["Open Waters AIS (https://openwaters.io/ais/)", ...[...s].sort()];
}

const kat = (v) => Math.round(v * 1e6) / 1e6;

/** "minLat,minLon,maxLat,maxLon" → hizmet bölgesine kırpılmış kutu. */
export function aisBboxDogrula(metin) {
  if (typeof metin !== "string" || !metin) return { hata: "bbox gerekli: minLat,minLon,maxLat,maxLon" };
  const p = metin.split(",").map((x) => x.trim());
  if (p.length !== 4 || p.some((x) => !/^-?\d{1,3}(\.\d{1,7})?$/.test(x)))
    return { hata: "bbox biçimi: minLat,minLon,maxLat,maxLon (ondalık derece)" };
  const [minLat, minLon, maxLat, maxLon] = p.map(Number);
  if (minLat >= maxLat || minLon >= maxLon) return { hata: "bbox: min değerler max değerlerden küçük olmalı" };
  const b = AIS_BOLGE;
  const k = {
    minLat: Math.max(minLat, b.latMin), minLon: Math.max(minLon, b.lonMin),
    maxLat: Math.min(maxLat, b.latMax), maxLon: Math.min(maxLon, b.lonMax),
  };
  if (k.minLat >= k.maxLat || k.minLon >= k.maxLon)
    return { hata: "bbox hizmet bölgesinin (Ege, Akdeniz, Marmara, Karadeniz) dışında" };
  const bolgeyeKirpildi = k.minLat !== minLat || k.minLon !== minLon || k.maxLat !== maxLat || k.maxLon !== maxLon;
  return { bbox: k, bolgeyeKirpildi };
}

/**
 * Sağlayıcıya gidecek kutu: alan sınırını aşan görünüm merkezden küçültülür, sonra 0,25° ızgaraya
 * dışa doğru yuvarlanır (aynı bölgeye bakan kullanıcılar aynı önbelleği paylaşır).
 */
export function sorguKutusu(b, sinir = AIS_ALAN_SINIRI) {
  const q = (v, f) => kat(f(kat(v / AIS_IZGARA)) * AIS_IZGARA);
  const cLat = (b.minLat + b.maxLat) / 2, cLon = (b.minLon + b.maxLon) / 2;
  const g = b.maxLon - b.minLon, y = b.maxLat - b.minLat;
  let k = Math.min(1, Math.sqrt(sinir / (g * y)));
  for (let i = 0; i < 60; i++) {
    const kutu = {
      minLat: q(cLat - (y * k) / 2, Math.floor), minLon: q(cLon - (g * k) / 2, Math.floor),
      maxLat: q(cLat + (y * k) / 2, Math.ceil), maxLon: q(cLon + (g * k) / 2, Math.ceil),
    };
    if ((kutu.maxLat - kutu.minLat) * (kutu.maxLon - kutu.minLon) <= sinir) return { kutu, kirpildi: k < 1 };
    k *= 0.95;
  }
  return { kutu: { minLat: q(cLat - 1, Math.floor), minLon: q(cLon - 1, Math.floor), maxLat: q(cLat + 1, Math.ceil), maxLon: q(cLon + 1, Math.ceil) }, kirpildi: true };
}
export const kutuAnahtari = (k) => `${k.minLat},${k.minLon},${k.maxLat},${k.maxLon}`;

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
export const metinVeya = (v, max = 40) => {
  if (typeof v !== "string") return null;
  const s = v.replace(/@+/g, " ").replace(/[\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim(); // AIS dolgu "@"
  return s ? s.slice(0, max) : null;
};
const yuvarla = (v, b) => (v === null ? null : Math.round(v * 10 ** b) / 10 ** b);

/**
 * Ham alanlardan API gemi kaydı. AIS "yok" değerleri null olur:
 * sog 102.3, cog 360, heading 511, nav_durum 15, tip 0, boy/en 0. Geçersiz MMSI veya konumda null.
 * "kaynak": kaydın veri kaynağı (lisans gereği her kayıtla birlikte taşınır).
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
  return {
    mmsi,
    ad: metinVeya(h.ad, 30),
    cagri: metinVeya(h.cagri, 10),
    imo: Number.isInteger(h.imo) && h.imo >= 1000000 && h.imo <= 9999999 ? h.imo : null,
    tip,
    tip_grubu: tipGrubu(tip),
    lat: yuvarla(lat, 5),
    lon: yuvarla(lon, 5),
    sog: yuvarla(sayiVeya(h.sog, 0, 102.2, null), 1),
    cog: yuvarla(sayiVeya(h.cog, 0, 359.9, null), 1),
    heading: sayiVeya(h.heading, 0, 359, null),
    nav_durum: Number.isInteger(h.nav_durum) && h.nav_durum >= 0 && h.nav_durum <= 14 ? h.nav_durum : null,
    boy: sayiVeya(h.boy, 1, 500, null),
    en: sayiVeya(h.en, 1, 80, null),
    hedef: metinVeya(h.hedef, 30),
    eta: metinVeya(h.eta, 20),
    son_gorulme: zaman.toISOString(),
    kaynak: typeof h.kaynak === "string" ? h.kaynak.slice(0, 30) : null,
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

export const aisYaniti = (gemiler, { durum = "canli", simdi = Date.now(), kaynak, kesildi = false, atiflar = [] }) => ({
  surum: 1, guncelleme: new Date(simdi).toISOString(), kaynak, durum, yenile_sn: AIS_YENILE_SN, kesildi, atiflar, gemiler,
});

/** İz sadeleştirme: en fazla `max` nokta; ilk ve son nokta korunur, aradakiler eşit aralıkla seçilir. */
export function izSadelestir(noktalar, max = IZ_MAX_NOKTA) {
  if (noktalar.length <= max) return noktalar;
  const s = [];
  for (let i = 0; i < max; i++) s.push(noktalar[Math.round((i * (noktalar.length - 1)) / (max - 1))]);
  return s;
}

export const mmsiDogrula = (m) => (/^\d{9}$/.test(m || "") ? Number(m) : null);

// ---------- Sağlayıcı kaydı ----------
export const SAGLAYICILAR = {};
export const saglayiciAdi = (env) =>
  env.AIS_SAGLAYICI && Object.hasOwn(SAGLAYICILAR, env.AIS_SAGLAYICI) ? env.AIS_SAGLAYICI : null;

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

const ilerlet = (lat, lon, sog, cog, saat) => {
  if (!(sog > 0.5) || cog === null) return [lat, lon];
  const nm = sog * saat;
  return [lat + (nm / 60) * Math.cos((cog * Math.PI) / 180),
    lon + ((nm / 60) * Math.sin((cog * Math.PI) / 180)) / Math.cos((lat * Math.PI) / 180)];
};

/** Deneme gemileri; hareket edenler zamanla rotaları boyunca ilerler (10 dakikalık döngü). */
export function ornekGemiler(simdi = Date.now()) {
  const dongu = (simdi % 600000) / 3600000;
  return ORNEK.map(([mmsi, ad, cagri, tip, lat, lon, sog, cog, nav, boy, en, hedef], i) => {
    const [la, lo] = ilerlet(lat, lon, sog, cog, dongu);
    return gemiKaydi({
      mmsi, ad, cagri, imo: null, tip, lat: la, lon: lo, sog, cog, heading: cog === null ? null : Math.round(cog),
      nav_durum: nav, boy, en, hedef, eta: hedef ? "12-20 18:00" : null,
      son_gorulme: new Date(simdi - (i % 7) * 20000).toISOString(), kaynak: "ornek",
    });
  });
}

/** Deneme izi: geminin son 2 saatlik geçmişi (5 dakikada bir). */
export function ornekIz(mmsi, simdi = Date.now()) {
  const g = ornekGemiler(simdi).find((x) => x.mmsi === mmsi);
  if (!g) return null;
  const n = [];
  for (let dk = 120; dk >= 0; dk -= 5) {
    const [la, lo] = ilerlet(g.lat, g.lon, g.sog, g.cog === null ? null : (g.cog + 180) % 360, dk / 60);
    n.push([yuvarla(la, 5), yuvarla(lo, 5), new Date(simdi - dk * 60000).toISOString(), g.sog]);
  }
  return n;
}
