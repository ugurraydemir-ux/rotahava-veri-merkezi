// İmzalı yazma istekleri (tekrar saldırısı koruması). Özellik: ../../docs/imza.md
// İmza anahtarı: cihaz_anahtari (64 hex = 32 bayt) Ed25519 tohumu olarak kullanılır.
// Ed25519 deterministiktir: sunucu aynı tohumla aynı mesajı imzalayıp sabit sürede karşılaştırır.

export const IMZA_PENCERE_MS = 5 * 60 * 1000; // ±5 dk
export const NONCE_TTL_MS = 10 * 60 * 1000;
const PKCS8_ONEK = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];
const NONCE_RE = /^[A-Za-z0-9_-]{22,128}$/;
const IMZA_RE = /^[A-Za-z0-9_-]{86}$/; // 64 bayt, base64url, dolgusuz

const hexBayt = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const baytHex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const b64url = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlCoz = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

export async function govdeOzeti(bayt) {
  return baytHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bayt)));
}

/** İmzalanan metin: YÖNTEM\nYOL\nZAMAN\nNONCE\nsha256hex(gövde) */
export const imzaMetni = (yontem, yol, zaman, nonce, ozet) => `${yontem}\n${yol}\n${zaman}\n${nonce}\n${ozet}`;

async function anahtarAl(cihazAnahtari) {
  const pkcs8 = new Uint8Array([...PKCS8_ONEK, ...hexBayt(cihazAnahtari)]);
  return crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
}

/** İstemci tarafı ile aynı imzalama (testler ve başvuru için). Dönüş: base64url imza. */
export async function imzala(cihazAnahtari, metin) {
  const s = await crypto.subtle.sign({ name: "Ed25519" }, await anahtarAl(cihazAnahtari), new TextEncoder().encode(metin));
  return b64url(new Uint8Array(s));
}

/**
 * Başlıkları denetler (nonce tekrarını çağıran denetler).
 * Dönüş: { durum: "yok" } | { durum: "gecerli", nonce } | { durum: "gecersiz", neden }
 */
export async function imzaDenetle({ yontem, yol, zaman, nonce, imza, govdeBayt, cihazAnahtari, simdi }) {
  if (!zaman && !nonce && !imza) return { durum: "yok" };
  const ret = (neden) => ({ durum: "gecersiz", neden });
  if (!zaman || !nonce || !imza) return ret("eksik_baslik");
  if (!/^\d{13}$/.test(zaman)) return ret("zaman_bicim");
  if (Math.abs(simdi - Number(zaman)) > IMZA_PENCERE_MS) return ret("zaman_disi");
  if (!NONCE_RE.test(nonce)) return ret("nonce_bicim");
  if (!IMZA_RE.test(imza)) return ret("imza_bicim");
  if (!cihazAnahtari) return ret("anahtar_yok");
  const metin = imzaMetni(yontem, yol, zaman, nonce, await govdeOzeti(govdeBayt));
  const beklenen = b64urlCoz(await imzala(cihazAnahtari, metin));
  const gelen = b64urlCoz(imza);
  if (gelen.length !== beklenen.length) return ret("imza_hatali");
  let fark = 0;
  for (let i = 0; i < beklenen.length; i++) fark |= beklenen[i] ^ gelen[i];
  return fark === 0 ? { durum: "gecerli", nonce } : ret("imza_hatali");
}
