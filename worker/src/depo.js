// Canlı veri deposu: tek bir Durable Object (güçlü tutarlılık, yarış durumu yok).
// Anahtarlar:
//   k:<id>            iç kayıt (uye_kodu dahil; asla dışarı verilmez)
//   b:<id>            bildirimde bulunanların özetleri (HMAC) listesi
//   f:<id>            "faydalı" oyu verenlerin üye kodları listesi
//   s:<gun>:<anahtar> günlük hız sınırı sayaçları (eski günler kendiliğinden temizlenir)
//   temizlik          son sayaç temizliği günü

import { MAX_KAYIT } from "../../scripts/lib/sabitler.js";
import { IstekHatasi } from "./dogrulama.js";

const yanit = (veri, durum = 200) =>
  new Response(JSON.stringify(veri), { status: durum, headers: { "Content-Type": "application/json" } });

export class VeriDeposu {
  constructor(state) {
    this.storage = state.storage;
    this.aisOnbellek = new Map(); // AIS yanıt önbelleği (yalnız bellekte)
    this.owDk = 0;
    this.owSayac = 0;
    this.hiz = new Map(); // dakikalık kayan pencere sayaçları (yalnız bellekte)
    this.sonNonceTemizlik = 0;
  }

  /** İki kovalı kayan pencere (60 sn). Sınırdaysa false; reddedilen istek sayılmaz. */
  hizUygun({ anahtar, limit, simdi }) {
    const dk = Math.floor(simdi / 60000);
    let k = this.hiz.get(anahtar);
    if (!k || k.dk < dk - 1) k = { dk, n: 0, onceki: 0 };
    else if (k.dk === dk - 1) k = { dk, n: 0, onceki: k.n };
    const tahmin = k.onceki * (1 - (simdi % 60000) / 60000) + k.n;
    if (tahmin >= limit) {
      this.hiz.set(anahtar, k);
      return false;
    }
    k.n++;
    this.hiz.set(anahtar, k);
    if (this.hiz.size > 20000) for (const [a, v] of this.hiz) if (v.dk < dk - 1) this.hiz.delete(a);
    return true;
  }

  async fetch(istek) {
    const { islem, _hiz, ...a } = await istek.json();
    if (_hiz && !this.hizUygun(_hiz)) return yanit({ _hizAsildi: true });
    const ad = `_${islem}`;
    if (typeof islem !== "string" || !Object.hasOwn(VeriDeposu.prototype, ad) || typeof this[ad] !== "function")
      return yanit({ hata: "bilinmeyen işlem" }, 400);
    const f = this[ad];
    return yanit(await f.call(this, a));
  }

  // ---------- kayıtlar ----------
  async _ekle({ kayit }) {
    await this.storage.put(`k:${kayit.id}`, kayit);
    return { ok: true };
  }

  /** Toplam kayıt kotası (MAX_KAYIT). */
  async _kota() {
    const m = await this.storage.list({ prefix: "k:", limit: MAX_KAYIT });
    return { dolu: m.size >= MAX_KAYIT, sayi: m.size };
  }

  async _listele({ gizliler = false }) {
    const m = await this.storage.list({ prefix: "k:" });
    return { kayitlar: [...m.values()].filter((k) => !!k.gizli === gizliler) };
  }

  async _getir({ id }) {
    return { kayit: (await this.storage.get(`k:${id}`)) ?? null };
  }

  async kaldir(id) {
    await this.storage.delete([`k:${id}`, `b:${id}`, `f:${id}`]);
  }

  /** Sahibi silebilir. Dönüş: { durum: "silindi"|"yasak"|"yok", kayit? } */
  async _sil({ id, uyeKodu }) {
    const k = await this.storage.get(`k:${id}`);
    if (!k) return { durum: "yok" };
    if (k.uye_kodu !== uyeKodu) return { durum: "yasak" };
    await this.kaldir(id);
    return { durum: "silindi", kayit: k };
  }

  /** Üyenin tüm kayıtları (gizliler dahil). */
  async _uyeKayitlari({ uyeKodu }) {
    const m = await this.storage.list({ prefix: "k:" });
    return { kayitlar: [...m.values()].filter((k) => k.uye_kodu === uyeKodu) };
  }

  /** Üyenin tüm kayıtlarını (gizliler dahil) siler. */
  async _uyeSil({ uyeKodu }) {
    const m = await this.storage.list({ prefix: "k:" });
    const silinen = [...m.values()].filter((k) => k.uye_kodu === uyeKodu);
    for (const k of silinen) await this.kaldir(k.id);
    return { kayitlar: silinen };
  }

  /** Yönetici: kaydı koşulsuz siler. */
  async _yoneticiSil({ id }) {
    const k = await this.storage.get(`k:${id}`);
    if (!k) return { kayit: null };
    await this.kaldir(id);
    return { kayit: k };
  }

  // ---------- bildirim ----------
  /**
   * Farklı bildirenleri sayar; eşik aşılınca (veya anında gizle denince) kaydı gizler.
   * Dönüş: { durum: "yok" } | { sayi, gizlendi (bu çağrıda gizlendi mi), zatenGizli, kayit }
   */
  async _bildir({ id, bildiren, esik, aninda }) {
    const k = await this.storage.get(`k:${id}`);
    if (!k) return { durum: "yok" };
    // Eski biçim ("u:<kod>" / "ip:<özet>") nesneye çevrilir.
    const liste = ((await this.storage.get(`b:${id}`)) ?? []).map((x) =>
      typeof x === "string" ? (x.startsWith("u:") ? { u: x.slice(2), i: null } : { u: null, i: x.slice(3) }) : x);
    const yeni = typeof bildiren === "string"
      ? (bildiren.startsWith("u:") ? { u: bildiren.slice(2), i: null } : { u: null, i: bildiren.slice(3) })
      : { u: bildiren?.u ?? null, i: bildiren?.i ?? null };
    const ayni = liste.some((x) => (yeni.u && x.u === yeni.u) || (yeni.i && x.i === yeni.i));
    if (!ayni) liste.push(yeni);
    await this.storage.put(`b:${id}`, liste);
    const zatenGizli = !!k.gizli;
    let gizlendi = false;
    if (!zatenGizli && (aninda || liste.length >= esik)) {
      k.gizli = true;
      await this.storage.put(`k:${id}`, k);
      gizlendi = true;
    }
    return { sayi: liste.length, gizlendi, zatenGizli, kayit: k };
  }

  /** Yönetici: gizli kaydı geri açar, bildirimleri sıfırlar. */
  async _geriYukle({ id }) {
    const k = await this.storage.get(`k:${id}`);
    if (!k) return { kayit: null };
    k.gizli = false;
    await this.storage.put(`k:${id}`, k);
    await this.storage.delete(`b:${id}`);
    return { kayit: k };
  }

  // ---------- faydalı oyu ----------
  async _faydali({ id, uyeKodu }) {
    const k = await this.storage.get(`k:${id}`);
    if (!k || k.gizli) return { durum: "yok" };
    const liste = (await this.storage.get(`f:${id}`)) ?? [];
    const i = liste.indexOf(uyeKodu);
    const benim = i < 0;
    if (benim) liste.push(uyeKodu);
    else liste.splice(i, 1);
    await this.storage.put(`f:${id}`, liste);
    k.faydali = liste.length;
    await this.storage.put(`k:${id}`, k);
    return { faydali: liste.length, benim };
  }

  // ---------- AIS: hız sınırı + önbellek + kaynak bütçesi tek çağrıda ----------
  // Önbellek yalnız bellekte (yazma maliyeti yok). Bütçe: dakikada en fazla butceDk kaynak isteği
  // (Open Waters kişisel sınırı dakikada 60 alan/liste sorgusu; pay bırakılır).
  async _aisAl({ gun, sayac, limit, anahtar, simdi, ttlMs, butceDk = 50 }) {
    const s = await this._sinir({ gun, sayaclar: [[sayac, limit]] });
    if (!s.ok) return { ok: false };
    const k = this.aisOnbellek.get(anahtar);
    if (k && simdi - k.zaman < ttlMs) return { ok: true, taze: k };
    const dk = Math.floor(simdi / 60000);
    if (this.owDk !== dk) {
      this.owDk = dk;
      this.owSayac = 0;
    }
    const butce = this.owSayac < butceDk;
    if (butce) this.owSayac++;
    const token = butce ? ((await this.storage.get("ow:token")) ?? null) : null;
    return { ok: true, eski: k && simdi - k.zaman < 10 * 60000 ? k : null, butce, token };
  }

  async _aisKoy({ anahtar, veri, zaman }) {
    if (this.aisOnbellek.size >= 300) {
      const eskiler = [...this.aisOnbellek].sort((a, b) => a[1].zaman - b[1].zaman);
      for (const [a] of eskiler.slice(0, 100)) this.aisOnbellek.delete(a);
    }
    this.aisOnbellek.set(anahtar, { zaman, veri });
    return { ok: true };
  }

  async _owTokenKoy({ token }) {
    await this.storage.put("ow:token", token);
    return { ok: true };
  }

  // ---------- anahtar taşıma (cihaz_anahtari → açık anahtar) ----------
  async _tasinmaDurumu({ eski }) {
    return { yeni: (await this.storage.get(`t:${eski}`)) ?? null };
  }

  /** Eski üye kodunun kayıtlarını ve faydalı oylarını yeni koda bağlar; eski kod bundan sonra reddedilir. */
  async _anahtarTasi({ eski, yeni }) {
    const t = await this.storage.get(`t:${eski}`);
    if (t) return t === yeni ? { durum: "tasindi", adet: 0, zaten: true } : { durum: "baska" };
    let adet = 0;
    for (const k of (await this.storage.list({ prefix: "k:" })).values()) {
      if (k.uye_kodu !== eski) continue;
      k.uye_kodu = yeni;
      await this.storage.put(`k:${k.id}`, k);
      adet++;
    }
    for (const [a, liste] of await this.storage.list({ prefix: "f:" })) {
      if (!liste.includes(eski)) continue;
      await this.storage.put(a, [...new Set(liste.map((x) => (x === eski ? yeni : x)))]);
    }
    await this.storage.put(`t:${eski}`, yeni);
    return { durum: "tasindi", adet };
  }

  // ---------- imza istatistiği (kişisel veri yok: yalnız durum|uç sayaçları, 7 gün) ----------
  async _imzaSay({ gun, anahtar }) {
    const a = `i:${gun}:${anahtar}`;
    await this.storage.put(a, ((await this.storage.get(a)) ?? 0) + 1);
    if (this.imzaGun !== gun) {
      this.imzaGun = gun;
      const sinir = new Date(Date.UTC(+gun.slice(0, 4), +gun.slice(4, 6) - 1, +gun.slice(6, 8)) - 7 * 864e5)
        .toISOString().slice(0, 10).replace(/-/g, "");
      const eski = [...(await this.storage.list({ prefix: "i:" })).keys()].filter((k) => k.slice(2, 10) < sinir);
      for (let i = 0; i < eski.length; i += 128) await this.storage.delete(eski.slice(i, i + 128));
    }
    return { ok: true };
  }

  async _imzaIstatistik() {
    const tasima = (await this.storage.list({ prefix: "t:" })).size;
    const sayaclar = Object.fromEntries(await this.storage.list({ prefix: "i:" }));
    return { tasima, sayaclar };
  }

  // ---------- imzalı istek: nonce tekrarı ----------
  /** Nonce ilk kez görülüyorsa kaydeder (ttlMs). Dönüş: { yeni }. */
  async _nonce({ nonce, simdi, ttlMs }) {
    const a = `n:${nonce}`;
    const bitis = await this.storage.get(a);
    if (bitis && bitis > simdi) return { yeni: false };
    await this.storage.put(a, simdi + ttlMs);
    if (simdi - this.sonNonceTemizlik > ttlMs) {
      this.sonNonceTemizlik = simdi;
      const m = await this.storage.list({ prefix: "n:" });
      const sil = [...m].filter(([, t]) => t <= simdi).map(([k]) => k);
      for (let i = 0; i < sil.length; i += 128) await this.storage.delete(sil.slice(i, i + 128));
    }
    return { yeni: true };
  }

  // ---------- hız sınırı ----------
  /** Sayacı artırmadan okur. */
  async _sinirOku({ gun, anahtar }) {
    return { sayi: (await this.storage.get(`s:${gun}:${anahtar}`)) ?? 0 };
  }

  /** sayaclar: [[anahtar, limit], ...]. Biri doluysa { ok:false }, değilse hepsini artırır. */
  async _sinir({ gun, sayaclar }) {
    if ((await this.storage.get("temizlik")) !== gun) {
      const eski = await this.storage.list({ prefix: "s:" });
      const sil = [...eski.keys()].filter((a) => !a.startsWith(`s:${gun}:`));
      for (let i = 0; i < sil.length; i += 128) await this.storage.delete(sil.slice(i, i + 128));
      await this.storage.put("temizlik", gun);
    }
    const anahtarlar = sayaclar.map(([a]) => `s:${gun}:${a}`);
    const degerler = await Promise.all(anahtarlar.map((a) => this.storage.get(a)));
    if (sayaclar.some(([, limit], i) => (degerler[i] ?? 0) >= limit)) return { ok: false };
    for (let i = 0; i < anahtarlar.length; i++) await this.storage.put(anahtarlar[i], (degerler[i] ?? 0) + 1);
    return { ok: true };
  }
}

/** Worker tarafı: DO'ya JSON-RPC çağrısı. */
// hiz: { anahtar, limit } verilirse yalnız İLK çağrıda DO içinde dakikalık sınır denetlenir (ek DO isteği yok).
export function depoIstemcisi(env, hiz = null) {
  const stub = env.DEPO.get(env.DEPO.idFromName("ana"));
  let bekleyen = hiz;
  return async (islem, args = {}) => {
    const ek = bekleyen ? { _hiz: { ...bekleyen, simdi: Date.now() } } : {};
    bekleyen = null;
    const y = await stub.fetch("https://depo/rpc", { method: "POST", body: JSON.stringify({ islem, ...args, ...ek }) });
    if (!y.ok) throw new Error(`depo ${islem} -> ${y.status}`);
    const j = await y.json();
    if (j && j._hizAsildi) throw new IstekHatasi(429, "Çok fazla istek. Lütfen biraz bekleyin.", { "Retry-After": "60" });
    return j;
  };
}
