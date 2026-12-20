// İmzalı yazma istekleri (açık anahtar modeli). Özellik: ../../docs/imza.md
// Telefon cihaz_anahtari'nı (32 bayt) Ed25519 tohumu olarak kullanır ve yalnız AÇIK anahtarı gönderir;
// sunucu imzayı crypto.subtle "Ed25519" verify ile doğrular. Gizli anahtar telefondan çıkmaz.

export const IMZA_PENCERE_MS = 5 * 60 * 1000; // ±5 dk
export const NONCE_TTL_MS = 10 * 60 * 1000;
const PKCS8_ONEK = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];
const NONCE_RE = /^[A-Za-z0-9_-]{22,128}$/;
const IMZA_RE = /^[A-Za-z0-9_-]{86}$/; // 64 bayt, base64url, dolgusuz
const ACIK_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bayt, base64url, dolgusuz

const hexBayt = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const baytHex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const b64url = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlCoz = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

export async function govdeOzeti(bayt) {
  return baytHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bayt)));
}

/** İmzalanan metin: YÖNTEM\nYOL\nZAMAN\nNONCE\nsha256hex(gövde) */
export const imzaMetni = (yontem, yol, zaman, nonce, ozet) => `${yontem}\n${yol}\n${zaman}\n${nonce}\n${ozet}`;

// ---- İstemci tarafının başvuru uygulaması (testler için) ----
const ozelAnahtar = (tohumHex, disari = false) =>
  crypto.subtle.importKey("pkcs8", new Uint8Array([...PKCS8_ONEK, ...hexBayt(tohumHex)]), { name: "Ed25519" }, disari, ["sign"]);
/** Tohumdan (cihaz_anahtari) açık anahtar, base64url (43 karakter). */
export async function acikAnahtar(tohumHex) {
  return (await crypto.subtle.exportKey("jwk", await ozelAnahtar(tohumHex, true))).x;
}
/** Tohumla imzalar. Dönüş: base64url imza (86 karakter). */
export async function imzala(tohumHex, metin) {
  const s = await crypto.subtle.sign({ name: "Ed25519" }, await ozelAnahtar(tohumHex), new TextEncoder().encode(metin));
  return b64url(new Uint8Array(s));
}

/**
 * Başlıkları denetler (nonce tekrarını çağıran denetler).
 * Dönüş: { durum: "yok" } | { durum: "gecerli", nonce, acik } | { durum: "gecersiz", neden }
 */
export async function imzaDenetle({ yontem, yol, zaman, nonce, imza, acik, govdeBayt, simdi }) {
  if (!zaman && !nonce && !imza && !acik) return { durum: "yok" };
  const ret = (neden) => ({ durum: "gecersiz", neden });
  if (!zaman || !nonce || !imza || !acik) return ret("eksik_baslik");
  if (!/^\d{13}$/.test(zaman)) return ret("zaman_bicim");
  if (Math.abs(simdi - Number(zaman)) > IMZA_PENCERE_MS) return ret("zaman_disi");
  if (!NONCE_RE.test(nonce)) return ret("nonce_bicim");
  if (!IMZA_RE.test(imza)) return ret("imza_bicim");
  if (!ACIK_RE.test(acik)) return ret("acik_bicim");
  let anahtar;
  try {
    anahtar = await crypto.subtle.importKey("raw", b64urlCoz(acik), { name: "Ed25519" }, false, ["verify"]);
  } catch {
    return ret("acik_bicim");
  }
  const metin = imzaMetni(yontem, yol, zaman, nonce, await govdeOzeti(govdeBayt));
  let dogru = false;
  try {
    dogru = await crypto.subtle.verify({ name: "Ed25519" }, anahtar, b64urlCoz(imza), new TextEncoder().encode(metin));
  } catch {
    dogru = false;
  }
  return dogru ? { durum: "gecerli", nonce, acik } : ret("imza_hatali");
}
