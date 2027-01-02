// Üye konum paylaşımı (isteğe bağlı, açık rızalı). Yalnız SON konum tutulur; geçmiş/iz tutulmaz.
// Kimlik: imzalı istekteki açık anahtardan türetilen ayrı bir takma kimlik (koy kayıtlarındaki "Üye #…" ile eşlenemez).
// Kayıt; kapatınca hemen, süre dolunca ya da 2 saat güncellenmeyince (haritadan kalkınca) alarm ile silinir; azami 24 saat.
// Grup resmi (küçültülmüş JPEG, f:<kod>) yalnız üyelere verilir; grup kapanınca silinir.
// Grup: kodla girilen, süreli liste. "Yalnız grubum" diye paylaşılan konum yalnız o grubun üyelerine verilir.
import { IstekHatasi, base64Coz } from "./dogrulama.js";
import { imzaDenetle } from "./imza.js";
import { metinDenetle, gorselDenetle, KESIN_RET } from "./moderasyon.js";
import { fotoSorunu } from "../../scripts/lib/gorsel.js";
import { ipOzeti, gunDamgasi } from "./kimlik.js";

export const RIZA_SURUM = "konum-paylasimi-v2";
/** Yalnız gruba paylaşımın ayrı açık rızası: eski sunucu bu sürümü tanımaz ve reddeder, konum yanlışlıkla herkese açılmaz. */
export const RIZA_GRUP = "konum-grup-v1";
/** Grup: kodla girilir, seçilen gün sayısı dolunca silinir. Kodda karışan harf/rakam (I, L, O, 0, 1) yok. */
export const GRUP_GUN = [1, 3, 7, 30], GRUP_AZAMI_UYE = 150, GRUP_IP_GUNLUK = 20, GRUP_YANLIS_GUNLUK = 50,
  GRUP_RESIM_GUNLUK = 20, GRUP_RESIM_BAYT = 48 * 1024;
const KOD_HARF = "ABCDEFGHJKMNPQRSTUVWXYZ23456789", KOD_RE = new RegExp(`^[${KOD_HARF}]{8}$`);
export const TTL_MS = 24 * 3600e3, GORUNUR_MS = 2 * 3600e3;
export const BILDIRIM_ESIGI = 3, YASAK_MS = 7 * 24 * 3600e3, BILDIRIM_OMUR_MS = 30 * 24 * 3600e3;
/** Aynı ağdan (IP özeti) günde en çok bu kadar yeni paylaşım: sahte teknelerle liste doldurulamasın. Marina ağı için geniş. */
export const YENI_IP_GUNLUK = 60;
const IP_OMUR_MS = 24 * 3600e3;
const MAX_LISTE = 300, MAX_GIZLE = 200, MAX_GOVDE = 16 * 1024, MAX_RESIM_GOVDE = 80 * 1024;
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

/** 8 harflik rastgele grup kodu (31^8 olasılık; yanlış denemeler ayrıca sınırlı). */
export function grupKodu() {
  let k = "";
  while (k.length < 8) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && k.length < 8) k += KOD_HARF[b % 31];
  return k;
}

export function konumDogrula(g, simdi) {
  if (g?.riza !== RIZA_SURUM && g?.riza !== RIZA_GRUP) hata(400, "Açık rıza gerekli.", { kod: "riza_gerekli" });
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
    ...(g.riza === RIZA_GRUP ? { grup: true } : {}),
  };
}

const kutuCoz = (k) => {
  if (k === undefined || k === null) return null;
  if (!Array.isArray(k) || k.length !== 4 || !k.every((x) => typeof x === "number" && Number.isFinite(x))) hata(400, "Alan geçersiz.");
  return k;
};

/** Takma ad / grup adı: yalnız kesin nedenler (hakaret, nefret…) reddedilir; kişi adına benzeyen tekne adı serbesttir. */
async function adUygunMu(env, metin) {
  try {
    const d = await metinDenetle(env.AI, metin);
    return d.uygun || !KESIN_RET.has(d.neden);
  } catch {
    hata(503, "Ad şu an denetlenemedi. Biraz sonra yeniden deneyin.");
  }
}

/** /v1/grup-kur | grup-katil | grup-ayril | grup-cikar. Grubun güncel hâli /v1/konum-liste yanıtında da gelir. */
async function grupIsle(yol, g, env, depo, ip, json) {
  const ret = (r) => {
    if (r.sinir) hata(429, "Bugün çok fazla deneme yapıldı. Lütfen yarın tekrar deneyin.", { kod: "grup_sinir" });
    if (r.grupta) hata(400, "Önce bulunduğunuz gruptan ayrılın.", { kod: "grupta" });
    if (r.yok) hata(400, "Grup bulunamadı ya da süresi doldu.", { kod: "grup_yok" });
    if (r.dolu) hata(400, "Grup dolu.", { kod: "grup_dolu" });
    return json(r);
  };
  if (yol === "/v1/grup-ayril") return ret(await depo("grupAyril"));
  if (yol === "/v1/grup-cikar") {
    if (typeof g.uye !== "string" || !UID_RE.test(g.uye)) hata(400, "Üye geçersiz.");
    return ret(await depo("grupCikar", { uye: g.uye }));
  }
  if (yol === "/v1/grup-resim") return json(await depo("grupResim"));
  if (yol === "/v1/grup-resim-yukle") {
    if (g.b64 === null) return ret(await depo("grupResimYaz", { b64: null, ip }));
    // Uygulama resmi 256×256'ya küçültür ve yeniden kodlar; üst veri (konum, cihaz) taşıyan resim burada da reddedilir.
    if (typeof g.b64 !== "string" || !g.b64 || g.b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(g.b64)) hata(400, "Resim geçersiz.");
    const b = base64Coz(g.b64);
    if (b.length > GRUP_RESIM_BAYT) hata(413, "Resim çok büyük.");
    const sorun = fotoSorunu(b, "jpeg");
    if (sorun) hata(sorun.durum ?? 400, sorun.hata);
    // Yapay zekâya gitmeden önce: yalnız kurucu, günlük sınırla.
    const izin = await depo("grupResimIzin", { ip });
    if (!izin.ok) return ret(izin);
    let r;
    try { r = await gorselDenetle(env.AI, { b64: g.b64, tur: "jpeg" }); } catch { hata(503, "Resim şu an denetlenemedi. Biraz sonra yeniden deneyin."); }
    if (!r.uygun && KESIN_RET.has(r.neden)) hata(400, "Resim uygun değil.", { kod: "resim_uygunsuz", neden: r.neden });
    return ret(await depo("grupResimYaz", { b64: g.b64, ip }));
  }
  const takma = takmaAd(g.takma);
  if (!takma) hata(400, "Takma ad uygun değil.", { kod: "ad_uygunsuz" });
  if (yol === "/v1/grup-kur") {
    const ad = takmaAd(g.ad);
    if (!ad) hata(400, "Grup adı uygun değil.", { kod: "ad_uygunsuz" });
    if (!GRUP_GUN.includes(g.gun)) hata(400, "Süre geçersiz.");
    if (!(await adUygunMu(env, `${ad}\n${takma}`))) hata(400, "Ad uygun değil.", { kod: "ad_uygunsuz" });
    return ret(await depo("grupKur", { ad, gun: g.gun, takma, ip }));
  }
  const kod = typeof g.kod === "string" ? g.kod.toUpperCase().replace(/[\s-]/g, "") : "";
  if (!KOD_RE.test(kod)) hata(400, "Grup kodu geçersiz.", { kod: "grup_yok" });
  if (!(await adUygunMu(env, takma))) hata(400, "Takma ad uygun değil.", { kod: "ad_uygunsuz" });
  return ret(await depo("grupKatil", { kod, takma, ip }));
}

/** POST /v1/konum | konum-sil | konum-liste | konum-bildir | grup-*. Hepsi imzalı; IP yalnız hız sınırında (özetle) kullanılır. */
export async function konumIsle(istek, env, yol, json) {
  if (!env.KONUM || !env.HMAC_SECRET) hata(500, "Sunucu yapılandırması eksik.");
  const bayt = new Uint8Array(await istek.arrayBuffer());
  if (bayt.byteLength > (yol === "/v1/grup-resim-yukle" ? MAX_RESIM_GOVDE : MAX_GOVDE)) hata(413, "İstek çok büyük.");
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

  if (yol.startsWith("/v1/grup-")) return grupIsle(yol, g, env, depo, ip, json);
  if (yol === "/v1/konum-sil") {
    await depo("sil", { z });
    return json({ durum: "silindi", ben });
  }
  if (yol === "/v1/konum-liste") return json({ ben, ...(await depo("liste", { kutu: kutuCoz(g.kutu) })) });
  if (yol === "/v1/konum-bildir") {
    if (typeof g.uye !== "string" || !UID_RE.test(g.uye) || g.uye === ben) hata(400, "Üye geçersiz.");
    if (!NEDENLER.includes(g.neden)) hata(400, "Neden geçersiz.");
    await depo("bildir", { uye: g.uye, neden: g.neden, ip });
    return json({ durum: "alindi" });
  }
  const k = konumDogrula(g, simdi);
  let r = await depo("yaz", { k, z, ip });
  if (r.adDenetle) {
    if (!(await adUygunMu(env, k.ad))) hata(400, "Takma ad uygun değil.", { kod: "ad_uygunsuz" });
    r = await depo("yaz", { k, z, ip, adOnayli: true });
  }
  if (r.grupYok) hata(403, "Grup bulunamadı ya da süresi doldu.", { kod: "grup_yok" });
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
    const f = { yaz: this.yaz, sil: this.sil, liste: this.liste, bildir: this.bildir, bildirimler: this.bildirimler,
      grupKur: this.grupKur, grupKatil: this.grupKatil, grupAyril: this.grupAyril, grupCikar: this.grupCikar,
      grupResim: this.grupResim, grupResimIzin: this.grupResimIzin, grupResimYaz: this.grupResimYaz }[islem];
    if (!f) return new Response("{}", { status: 400 });
    return new Response(JSON.stringify(await f.call(this, a)), { headers: { "Content-Type": "application/json" } });
  }

  async alarmKur(simdi) {
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(simdi + 15 * 60e3);
  }

  // ---------- Gruplar: g:<kod> = { ad, kurucu, bitis, uyeler: { uye: takma ad }, atilan: [uye] }, u:<uye> = kod ----------
  /** Üyenin geçerli grubu: { kod, g } | null. */
  async grubum(ben, simdi) {
    const kod = await this.storage.get(`u:${ben}`);
    const g = kod && (await this.storage.get(`g:${kod}`));
    return g && g.bitis > simdi && Object.hasOwn(g.uyeler, ben) ? { kod, g } : null;
  }

  ozet(ben, x) {
    if (!x) return null;
    const { kod, g } = x;
    return {
      kod, ad: g.ad, bitis: g.bitis, kurucu: g.kurucu === ben, resim: g.resim ?? null,
      uyeler: Object.entries(g.uyeler).map(([uye, ad]) => ({ uye, ad, kurucu: uye === g.kurucu })),
    };
  }

  /** Aynı ağdan günlük grup kurma (k) ve yanlış kod (h) sayacı; true: sınır aşıldı. */
  async grupSayaci(ip, simdi, alan, sinir, arttir) {
    const a = `m:${ip}`;
    const v = (await this.storage.get(a)) ?? { t: simdi };
    if ((v[alan] ?? 0) >= sinir) return true;
    if (arttir) await this.storage.put(a, { ...v, [alan]: (v[alan] ?? 0) + 1 });
    return false;
  }

  async grupKur({ ben, simdi, ad, gun, takma, ip }) {
    if (await this.grubum(ben, simdi)) return { grupta: true };
    if (await this.grupSayaci(ip, simdi, "k", GRUP_IP_GUNLUK, true)) return { sinir: true };
    let kod = grupKodu();
    while (await this.storage.get(`g:${kod}`)) kod = grupKodu();
    const g = { ad, kurucu: ben, bitis: simdi + gun * 864e5, uyeler: { [ben]: takma }, atilan: [] };
    await this.storage.put(`g:${kod}`, g);
    await this.storage.put(`u:${ben}`, kod);
    await this.alarmKur(simdi);
    return { ben, grup: this.ozet(ben, { kod, g }) };
  }

  async grupKatil({ ben, simdi, kod, takma, ip }) {
    const simdiki = await this.grubum(ben, simdi);
    if (simdiki && simdiki.kod !== kod) return { grupta: true };
    if (await this.grupSayaci(ip, simdi, "h", GRUP_YANLIS_GUNLUK, false)) return { sinir: true };
    const g = await this.storage.get(`g:${kod}`);
    if (!g || g.bitis <= simdi || g.atilan.includes(ben)) {
      await this.grupSayaci(ip, simdi, "h", GRUP_YANLIS_GUNLUK, true);
      await this.alarmKur(simdi);
      return { yok: true };
    }
    if (!Object.hasOwn(g.uyeler, ben) && Object.keys(g.uyeler).length >= GRUP_AZAMI_UYE) return { dolu: true };
    g.uyeler[ben] = takma;
    await this.storage.put(`g:${kod}`, g);
    await this.storage.put(`u:${ben}`, kod);
    return { ben, grup: this.ozet(ben, { kod, g }) };
  }

  /** Üyeyi gruptan çıkarır; gruba paylaştığı konum da hemen silinir. */
  async gruptanSil(kod, uye) {
    if ((await this.storage.get(`u:${uye}`)) === kod) await this.storage.delete(`u:${uye}`);
    if ((await this.storage.get(`p:${uye}`))?.grup === kod) await this.storage.delete(`p:${uye}`);
  }

  /** Kurucu ayrılınca grup herkes için kapanır. */
  async grupAyril({ ben, simdi }) {
    const x = await this.grubum(ben, simdi);
    if (!x) return { ben, grup: null };
    const { kod, g } = x;
    if (g.kurucu === ben) {
      for (const uye of Object.keys(g.uyeler)) await this.gruptanSil(kod, uye);
      await this.storage.delete([`g:${kod}`, `f:${kod}`]);
    } else {
      delete g.uyeler[ben];
      await this.storage.put(`g:${kod}`, g);
      await this.gruptanSil(kod, ben);
    }
    return { ben, grup: null };
  }

  /** Grup resmi yalnız grubun üyelerine verilir. */
  async grupResim({ ben, simdi }) {
    const x = await this.grubum(ben, simdi);
    return x?.g.resim ? { resim: x.g.resim, b64: (await this.storage.get(`f:${x.kod}`)) ?? null } : { resim: null, b64: null };
  }

  async grupResimIzin({ ben, simdi, ip }) {
    if ((await this.grubum(ben, simdi))?.g.kurucu !== ben) return { yok: true };
    const sinir = await this.grupSayaci(ip, simdi, "f", GRUP_RESIM_GUNLUK, true);
    return sinir ? { sinir } : { ok: true };
  }

  /** b64 null: resmi kaldır. Sürüm (zaman) değişince üyeler resmi yeniden indirir. */
  async grupResimYaz({ ben, simdi, b64 }) {
    const x = await this.grubum(ben, simdi);
    if (x?.g.kurucu !== ben) return { yok: true };
    if (b64) {
      await this.storage.put(`f:${x.kod}`, b64);
      x.g.resim = simdi;
    } else {
      await this.storage.delete(`f:${x.kod}`);
      delete x.g.resim;
    }
    await this.storage.put(`g:${x.kod}`, x.g);
    return { ben, grup: this.ozet(ben, x) };
  }

  async grupCikar({ ben, simdi, uye }) {
    const x = await this.grubum(ben, simdi);
    if (!x || x.g.kurucu !== ben || uye === ben) return { yok: true };
    if (Object.hasOwn(x.g.uyeler, uye)) {
      delete x.g.uyeler[uye];
      x.g.atilan = [...x.g.atilan, uye].slice(-200);
      await this.storage.put(`g:${x.kod}`, x.g);
      await this.gruptanSil(x.kod, uye);
    }
    return { ben, grup: this.ozet(ben, x) };
  }

  async yaz({ ben, simdi, k: { grup: grupIcin, ...k }, z, ip, adOnayli }) {
    const yasak = await this.storage.get(`y:${ben}`);
    if (yasak > simdi) return { yasak };
    const x = grupIcin ? await this.grubum(ben, simdi) : null;
    if (grupIcin && !x) return { grupYok: true };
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
    await this.storage.put(`p:${ben}`, { ...k, ...(x ? { grup: x.kod } : {}), z, zaman: simdi });
    if (x && x.g.uyeler[ben] !== k.ad) {
      x.g.uyeler[ben] = k.ad; // takma ad değişti
      await this.storage.put(`g:${x.kod}`, x.g);
    }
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
    const out = [], x = await this.grubum(ben, simdi);
    for (const [a, p] of await this.storage.list({ prefix: "p:" })) {
      const uye = a.slice(2);
      if (uye === ben || p.bitis <= simdi || simdi - p.zaman > GORUNUR_MS || p.gizle.includes(ben)) continue;
      if (p.grup && p.grup !== x?.kod) continue; // yalnız kendi grubuna açık
      if (kutu && (p.lat < kutu[0] || p.lon < kutu[1] || p.lat > kutu[2] || p.lon > kutu[3])) continue;
      out.push({ uye, ad: p.ad, lat: p.lat, lon: p.lon, hiz: p.hiz, rota: p.rota, zaman: p.zaman, bitis: p.bitis,
        ...(x && Object.hasOwn(x.g.uyeler, uye) ? { grup: true } : {}) });
    }
    out.sort((a, b) => (b.grup ? 1 : 0) - (a.grup ? 1 : 0) || b.zaman - a.zaman);
    return { uyeler: out.slice(0, MAX_LISTE), grup: this.ozet(ben, x) };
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
    const hepsi = await this.storage.list();
    for (const [a, v] of hepsi) {
      if (a.startsWith("r:") && v.some((x) => x.i && simdi - x.t >= IP_OMUR_MS))
        await this.storage.put(a, v.map((x) => (simdi - x.t >= IP_OMUR_MS ? { b: x.b, n: x.n, t: x.t } : x)));
      const bitti = a.startsWith("p:") ? v.bitis <= simdi || simdi - v.zaman > GORUNUR_MS
        : a.startsWith("y:") ? v <= simdi
        : a.startsWith("x:") ? simdi - v > 10 * 60e3
        : a.startsWith("n:") || a.startsWith("m:") ? simdi - v.t >= IP_OMUR_MS
        : a.startsWith("g:") ? v.bitis <= simdi
        : a.startsWith("f:") ? !(hepsi.get(`g:${a.slice(2)}`)?.bitis > simdi)
        : a.startsWith("u:") ? !(hepsi.get(`g:${v}`)?.bitis > simdi)
        : a.startsWith("r:") ? v.every((x) => simdi - x.t >= BILDIRIM_OMUR_MS) : false;
      if (bitti) sil.push(a);
      else kalan++;
    }
    for (let i = 0; i < sil.length; i += 128) await this.storage.delete(sil.slice(i, i + 128));
    if (kalan) await this.storage.setAlarm(simdi + 15 * 60e3);
  }
}
