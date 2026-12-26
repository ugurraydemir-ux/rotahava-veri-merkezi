// Üye konum paylaşımı (isteğe bağlı, açık rızalı). Yalnız SON konum tutulur; geçmiş/iz tutulmaz.
// Kimlik: imzalı istekteki açık anahtardan türetilen ayrı bir takma kimlik (koy kayıtlarındaki "Üye #…" ile eşlenemez).
// Kayıt; kapatınca hemen, süre dolunca ya da 2 saat güncellenmeyince (haritadan kalkınca) alarm ile silinir; azami 24 saat.
import { IstekHatasi } from "./dogrulama.js";
import { imzaDenetle } from "./imza.js";
import { metinDenetle, KESIN_RET } from "./moderasyon.js";
import { ipOzeti, gunDamgasi } from "./kimlik.js";

export const RIZA_SURUM = "konum-paylasimi-v2";
export const TTL_MS = 24 * 3600e3, GORUNUR_MS = 2 * 3600e3;
export const BILDIRIM_ESIGI = 3, YASAK_MS = 7 * 24 * 3600e3, BILDIRIM_OMUR_MS = 30 * 24 * 3600e3;
/** Aynı ağdan (IP özeti) günde en çok bu kadar yeni paylaşım: sahte teknelerle liste doldurulamasın. Marina ağı için geniş. */
export const YENI_IP_GUNLUK = 60;
const IP_OMUR_MS = 24 * 3600e3;
const MAX_LISTE = 300, MAX_GIZLE = 200, MAX_GOVDE = 16 * 1024;
const UID_RE = /^[0-9a-f]{16}$/;
export const NEDENLER = ["name", "spam", "harass", "other"];

const hata = (durum, mesaj, ek) => { throw new IstekHatasi(durum, mesaj, undefined, ek); };
const kodla = new TextEncoder();

/** Konum kimliği: koy kayıtlarındaki üye kodundan bağımsız (biri bilinince öteki bulunamaz). */
export async function konumKimligi(gizli, acik) {
  const k = await crypto.subtle.importKey("raw", kodla.encode(gizli), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", k, kodla.encode(`konum|${acik}`)));
  return [...b.slice(0, 8)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** İletişim bilgisi, bağlantı ya da telefon içeren takma ad reddedilir. Dönüş: temiz ad | null. */
export function takmaAd(s) {
  if (typeof s !== "string") return null;
  const t = s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();
  const n = [...t].length;
  if (n < 2 || n > 24 || !/[\p{L}\p{N}]/u.test(t)) return null;
  if (/@|https?:|www\.|\.(com|net|org|tr|gr)\b/i.test(t) || (t.match(/\d/g) ?? []).length >= 7) return null;
  return t;
}

const sayi = (v, min, max) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null);

/** Sunucu da yuvarlar (~110 m): istemci hatası kesin konum sızdıramaz. */
const yuvarla = (v) => Math.round(v * 1000) / 1000;

export function konumDogrula(g, simdi) {
  if (g?.riza !== RIZA_SURUM) hata(400, "Açık rıza gerekli.", { kod: "riza_gerekli" });
  const ad = takmaAd(g.ad);
  if (!ad) hata(400, "Takma ad uygun değil.", { kod: "ad_uygunsuz" });
  const lat = sayi(g.lat, -90, 90), lon = sayi(g.lon, -180, 180);
  if (lat === null || lon === null) hata(400, "Konum geçersiz.");
  const bitis = g.bitis === null || g.bitis === undefined ? simdi + TTL_MS : sayi(g.bitis, simdi, simdi + 366 * 864e5);
  if (bitis === null) hata(400, "Bitiş zamanı geçersiz.");
  const gizle = g.gizle ?? [];
  if (!Array.isArray(gizle) || gizle.length > MAX_GIZLE || !gizle.every((x) => typeof x === "string" && UID_RE.test(x)))
    hata(400, "Engel listesi geçersiz.");
  const hiz = sayi(g.hiz, 0, 80), rota = sayi(g.rota, 0, 360);
  return {
    ad, lat: yuvarla(lat), lon: yuvarla(lon), hiz: hiz === null ? null : Math.round(hiz * 10) / 10,
    rota: rota === null ? null : Math.round(rota) % 360, bitis: Math.min(bitis, simdi + TTL_MS), gizle: [...new Set(gizle)],
  };
}

const kutuCoz = (k) => {
  if (k === undefined || k === null) return null;
  if (!Array.isArray(k) || k.length !== 4 || !k.every((x) => typeof x === "number" && Number.isFinite(x))) hata(400, "Alan geçersiz.");
  return k;
};

/** POST /v1/konum | konum-sil | konum-liste | konum-bildir. Hepsi imzalı; IP yalnız hız sınırında (özetle) kullanılır. */
export async function konumIsle(istek, env, yol, json) {
  if (!env.KONUM || !env.HMAC_SECRET) hata(500, "Sunucu yapılandırması eksik.");
  const bayt = new Uint8Array(await istek.arrayBuffer());
  if (bayt.byteLength > MAX_GOVDE) hata(413, "İstek çok büyük.");
  const h = istek.headers, simdi = Date.now();
  const s = await imzaDenetle({
    yontem: "POST", yol, zaman: h.get("X-RH-Zaman"), nonce: h.get("X-RH-Nonce"), imza: h.get("X-RH-Imza"),
    acik: h.get("X-RH-Acik"), govdeBayt: bayt, simdi,
  });
  if (s.durum === "yok") hata(401, "İstek imzası gerekli.", { kod: "imza_gerekli" });
  if (s.durum !== "gecerli") hata(401, "İstek imzası geçersiz.", { kod: "imza_gecersiz", neden: s.neden });
  let g;
  try { g = JSON.parse(new TextDecoder().decode(bayt)); } catch { hata(400, "Geçersiz JSON."); }
  if (!g || typeof g !== "object") hata(400, "Geçersiz JSON.");
  const ben = await konumKimligi(env.HMAC_SECRET, s.acik);
  const stub = env.KONUM.get(env.KONUM.idFromName("ana"));
  const depo = async (islem, a = {}) => {
    const y = await stub.fetch("https://konum/rpc", { method: "POST", body: JSON.stringify({ islem, ben, simdi, ...a }) });
    if (!y.ok) throw new Error(`konum ${islem} -> ${y.status}`);
    return y.json();
  };
  const ip = await ipOzeti(env.HMAC_SECRET, istek.headers.get("CF-Connecting-IP") || "yerel", gunDamgasi());
  // Tekrar oynatma: imzanın zamanı kayıttakinden eskiyse yazma/silme yok sayılır (ek nonce yazması gerekmez).
  const z = Number(h.get("X-RH-Zaman"));

  if (yol === "/v1/konum-sil") {
    await depo("sil", { z });
    return json({ durum: "silindi", ben });
  }
  if (yol === "/v1/konum-liste") return json({ ben, uyeler: (await depo("liste", { kutu: kutuCoz(g.kutu) })).uyeler });
  if (yol === "/v1/konum-bildir") {
    if (typeof g.uye !== "string" || !UID_RE.test(g.uye) || g.uye === ben) hata(400, "Üye geçersiz.");
    if (!NEDENLER.includes(g.neden)) hata(400, "Neden geçersiz.");
    await depo("bildir", { uye: g.uye, neden: g.neden, ip });
    return json({ durum: "alindi" });
  }
  const k = konumDogrula(g, simdi);
  let r = await depo("yaz", { k, z, ip });
  if (r.adDenetle) {
    let uygun = false;
    try {
      const d = await metinDenetle(env.AI, k.ad);
      // Yalnız kesin nedenler (hakaret, nefret…): tekne adı kişi adına benzediği için reddedilmez.
      uygun = d.uygun || !KESIN_RET.has(d.neden);
    } catch {
      hata(503, "Takma ad şu an denetlenemedi. Biraz sonra yeniden denenecek.");
    }
    if (!uygun) hata(400, "Takma ad uygun değil.", { kod: "ad_uygunsuz" });
    r = await depo("yaz", { k, z, ip, adOnayli: true });
  }
  if (r.dolu) hata(429, "Bu ağdan bugün çok fazla yeni paylaşım açıldı. Lütfen yarın tekrar deneyin.");
  if (r.yasak) hata(403, "Paylaşımınız, üye bildirimleri nedeniyle geçici olarak kapatıldı.", { kod: "yasakli", bitis: r.yasak });
  return json({ durum: "paylasildi", ben, bitis: k.bitis });
}

/** Canlı konumlar: tek Durable Object, koy kayıtlarından ayrı depo. */
export class KonumDeposu {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(istek) {
    const { islem, ...a } = await istek.json();
    const f = { yaz: this.yaz, sil: this.sil, liste: this.liste, bildir: this.bildir, bildirimler: this.bildirimler }[islem];
    if (!f) return new Response("{}", { status: 400 });
    return new Response(JSON.stringify(await f.call(this, a)), { headers: { "Content-Type": "application/json" } });
  }

  async alarmKur(simdi) {
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(simdi + 15 * 60e3);
  }

  async yaz({ ben, simdi, k, z, ip, adOnayli }) {
    const yasak = await this.storage.get(`y:${ben}`);
    if (yasak > simdi) return { yasak };
    const eski = await this.storage.get(`p:${ben}`);
    if (eski && z <= eski.z) return { ok: true };
    const silme = await this.storage.get(`x:${ben}`); // kapatmadan önce imzalanmış geç kalan istek konumu geri getirmesin
    if (silme && z <= silme) return { ok: true };
    let ag = null;
    if (!eski) {
      ag = (await this.storage.get(`n:${ip}`)) ?? { t: simdi, u: [] };
      if (!ag.u.includes(ben) && ag.u.length >= YENI_IP_GUNLUK) return { dolu: true };
    }
    if (!adOnayli && eski?.ad !== k.ad) return { adDenetle: true };
    if (ag && !ag.u.includes(ben)) await this.storage.put(`n:${ip}`, { ...ag, u: [...ag.u, ben] });
    await this.storage.put(`p:${ben}`, { ...k, z, zaman: simdi });
    await this.alarmKur(simdi);
    return { ok: true };
  }

  async sil({ ben, z, simdi }) {
    const eski = await this.storage.get(`p:${ben}`);
    if (eski && z < eski.z) return { ok: true }; // eski (tekrar oynatılan) silme isteği
    await this.storage.delete(`p:${ben}`);
    await this.storage.put(`x:${ben}`, z);
    await this.alarmKur(simdi);
    return { ok: true };
  }

  async liste({ ben, simdi, kutu }) {
    const out = [];
    for (const [a, p] of await this.storage.list({ prefix: "p:" })) {
      const uye = a.slice(2);
      if (uye === ben || p.bitis <= simdi || simdi - p.zaman > GORUNUR_MS || p.gizle.includes(ben)) continue;
      if (kutu && (p.lat < kutu[0] || p.lon < kutu[1] || p.lat > kutu[2] || p.lon > kutu[3])) continue;
      out.push({ uye, ad: p.ad, lat: p.lat, lon: p.lon, hiz: p.hiz, rota: p.rota, zaman: p.zaman, bitis: p.bitis });
    }
    out.sort((x, y) => y.zaman - x.zaman);
    return { uyeler: out.slice(0, MAX_LISTE) };
  }

  /**
   * Farklı üç üyenin bildirimi paylaşımı 7 gün kapatır; konum hemen silinir. Aynı ağdan aynı gün gelen bildirimler
   * bir sayılır: tek kişi üç anahtar üretip bir üyeyi susturamaz. Ağ özeti 24 saatte silinir (bkz. alarm).
   */
  async bildir({ ben, simdi, uye, neden, ip }) {
    const l = ((await this.storage.get(`r:${uye}`)) ?? []).filter((x) => simdi - x.t < BILDIRIM_OMUR_MS && x.b !== ben && !(ip && x.i === ip));
    l.push({ b: ben, n: neden, t: simdi, i: ip });
    await this.storage.put(`r:${uye}`, l);
    if (l.length >= BILDIRIM_ESIGI) {
      await this.storage.put(`y:${uye}`, simdi + YASAK_MS);
      await this.storage.delete(`p:${uye}`);
    }
    await this.alarmKur(simdi);
    return { ok: true };
  }

  /** Yönetici: bildirimler (bildirenin kimliği verilmez). */
  async bildirimler() {
    const out = [];
    for (const [a, l] of await this.storage.list({ prefix: "r:" }))
      out.push({ uye: a.slice(2), bildirim: l.map((x) => ({ neden: x.n, zaman: x.t })), yasak: (await this.storage.get(`y:${a.slice(2)}`)) ?? null });
    return { liste: out };
  }

  /** 15 dakikada bir: süresi dolan konumlar, yasaklar, eski bildirimler ve silme izleri temizlenir. */
  async alarm() {
    const simdi = Date.now(), sil = [];
    let kalan = 0;
    for (const [a, v] of await this.storage.list()) {
      if (a.startsWith("r:") && v.some((x) => x.i && simdi - x.t >= IP_OMUR_MS))
        await this.storage.put(a, v.map((x) => (simdi - x.t >= IP_OMUR_MS ? { b: x.b, n: x.n, t: x.t } : x)));
      const bitti = a.startsWith("p:") ? v.bitis <= simdi || simdi - v.zaman > GORUNUR_MS
        : a.startsWith("y:") ? v <= simdi
        : a.startsWith("x:") ? simdi - v > 10 * 60e3
        : a.startsWith("n:") ? simdi - v.t >= IP_OMUR_MS
        : a.startsWith("r:") ? v.every((x) => simdi - x.t >= BILDIRIM_OMUR_MS) : false;
      if (bitti) sil.push(a);
      else kalan++;
    }
    for (let i = 0; i < sil.length; i += 128) await this.storage.delete(sil.slice(i, i + 128));
    if (kalan) await this.storage.setAlarm(simdi + 15 * 60e3);
  }
}
