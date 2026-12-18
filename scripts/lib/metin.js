// Metin temizleme ve basit içerik süzgeci (e-posta, telefon, bağlantı, küfür).

// Kontrol karakterleri, görünmez/yön değiştiren karakterler (\n hariç).
const KONTROL_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

export function temizle(deger, { cokSatir = false } = {}) {
  let t = String(deger).normalize("NFC");
  t = t.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/\t/g, " ");
  t = t.replace(KONTROL_RE, "");
  if (cokSatir) {
    t = t
      .split("\n")
      .map((s) => s.replace(/ {2,}/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n");
  } else {
    t = t.replace(/\s+/g, " ");
  }
  return t.trim();
}

export const karakterSayisi = (s) => [...s].length;

export function kontrolKarakteriVarMi(s) {
  KONTROL_RE.lastIndex = 0;
  const var_ = KONTROL_RE.test(s);
  KONTROL_RE.lastIndex = 0;
  return var_;
}

const EPOSTA_RE = /[a-z0-9._%+\-]+\s*(?:@|\(at\)|\[at\])\s*[a-z0-9\-]+(?:\.[a-z0-9\-]+)*\.[a-z]{2,}/i;
const URL_RE =
  /(?:https?:\/\/|www\.|\b[a-z0-9\-]+\.(?:com|net|org|info|biz|io|co|me|app|ly|gl|gd|site|online|xyz|link|shop|store|tr|de|uk|ru|gr|eu|tv|cc|to)\b)/i;

// Ondalık derece koordinatları (36.12345) ve derece işaretli sayılar telefon sanılmasın.
const KOORDINAT_RE = /\b\d{1,3}[.,]\d{4,}\b|\d{1,3}\s*°/g;
const TEL_ADAY_RE = /\+?\(?\d[\d\s().\-\/]{5,}\d/g;

export function epostaVarMi(t) {
  return EPOSTA_RE.test(t);
}

export function baglantiVarMi(t) {
  return URL_RE.test(t);
}

export function telefonVarMi(t) {
  const sade = t.replace(KOORDINAT_RE, " ");
  for (const m of sade.matchAll(TEL_ADAY_RE)) {
    const rakam = m[0].replace(/\D/g, "").length;
    if (rakam >= 10 && rakam <= 13) return true;
  }
  return false;
}

// Temel küfür listesi. Uzun kökler harf katlanmış metinde parça olarak,
// kısa kelimeler yalnızca tam kelime olarak aranır.
const KATLA = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", â: "a", î: "i", û: "u" };
const katla = (s) =>
  s
    .toLocaleLowerCase("tr")
    .replace(/[çğıöşüâîû]/g, (c) => KATLA[c])
    .replace(/[^a-z0-9]+/g, " ");

const KUFUR_KOK = [
  "siktir", "sikerim", "sikeyim", "sikiyim", "sikik", "orospu", "yarrak", "pezevenk",
  "amcik", "gavat", "kahpe", "kaltak", "serefsiz", "fuck", "bitch", "motherf", "asshole",
];
const KUFUR_KELIME_KATLI = ["amk", "aq", "amina", "sik", "ibne", "shit", "cunt", "dick", "whore"];
const KUFUR_KELIME_HAM = ["göt", "piç", "oç"]; // katlanınca İngilizce kelimelerle karışır

export function uygunsuzMu(t) {
  const kelimeler = new Set(katla(t).split(" ").filter(Boolean));
  for (const k of kelimeler) if (KUFUR_KOK.some((w) => k.includes(w))) return true;
  if (KUFUR_KELIME_KATLI.some((w) => kelimeler.has(w))) return true;
  const ham = new Set(t.toLocaleLowerCase("tr").split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  return KUFUR_KELIME_HAM.some((w) => ham.has(w));
}

/** Metinde yasak içerik varsa Türkçe hata mesajı döndürür, yoksa null. */
export function icerikSorunu(t) {
  if (!t) return null;
  if (epostaVarMi(t)) return "e-posta adresi içeremez (kişisel veri)";
  if (baglantiVarMi(t)) return "internet bağlantısı içeremez";
  if (telefonVarMi(t)) return "telefon numarası içeremez (kişisel veri)";
  if (uygunsuzMu(t)) return "uygunsuz ifade içeriyor";
  return null;
}
