// Takma ad (pseudonim) üretimi. cihaz_anahtari ve IP hiçbir yere yazılmaz;
// yalnızca gizli anahtarla HMAC özetleri kullanılır.

const kodla = new TextEncoder();

async function hmacHex(gizli, mesaj) {
  const anahtar = await crypto.subtle.importKey(
    "raw",
    kodla.encode(gizli),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const imza = new Uint8Array(await crypto.subtle.sign("HMAC", anahtar, kodla.encode(mesaj)));
  return [...imza].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/**
 * uye_kodu = HMAC-SHA256(HMAC_SECRET, cihaz_anahtari) ilk 16 hex (64 bit).
 * Kayıt dosyalarında tam hâli (silme eşleştirmesi için), index.json'da yalnızca
 * ilk 6 hanesi ("Üye #a1b2c3") bulunur.
 */
export async function uyeKodu(gizli, cihazAnahtari) {
  return (await hmacHex(gizli, cihazAnahtari.toLowerCase())).slice(0, 16);
}

/** Açık anahtar (imzalı istemci) üye kodu: aynı 16 hex biçimi, sunucu gizlisiyle bağlı (dışarıdan hesaplanamaz). */
export async function acikUyeKodu(gizli, acik) {
  return (await hmacHex(gizli, `acik|${acik}`)).slice(0, 16);
}

/** Günlük değişen IP özeti; yalnızca KV'de, 24 saat ömürle tutulur. */
export async function ipOzeti(gizli, ip, gun) {
  return (await hmacHex(gizli, `ip|${gun}|${ip}`)).slice(0, 20);
}

const iki = (n) => String(n).padStart(2, "0");

/** UTC "YYYYMMDD" */
export const gunDamgasi = (t = new Date()) =>
  `${t.getUTCFullYear()}${iki(t.getUTCMonth() + 1)}${iki(t.getUTCDate())}`;

/** UTC "YYYY-MM-DD" */
export const tarihDamgasi = (t = new Date()) =>
  `${t.getUTCFullYear()}-${iki(t.getUTCMonth() + 1)}-${iki(t.getUTCDate())}`;

export function rastgeleHex(bayt) {
  const b = crypto.getRandomValues(new Uint8Array(bayt));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Zamana göre sıralanabilir kayıt kimliği: yyyymmdd-<8 hex> */
export const kayitIdUret = (t = new Date()) => `${gunDamgasi(t)}-${rastgeleHex(4)}`;

/** Bir sonraki UTC gece yarısına kalan saniye (Retry-After için). */
export function geceYarisinaSaniye(t = new Date()) {
  const yarin = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1);
  return Math.max(60, Math.ceil((yarin - t.getTime()) / 1000));
}
