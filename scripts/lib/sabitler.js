// Ortak sabitler: hem Worker hem depo betikleri (scripts/) kullanır.

export const DIP_DEGERLERI = ["kum", "camur", "kayalik", "deniz_cayiri", "cakil", "karisik"];
export const TUTUCULUK_DEGERLERI = ["iyi", "orta", "zayif"];
export const BILDIRIM_NEDENLERI = ["yanlis", "uygunsuz", "kisisel_veri", "diger"];

// Hizmet bölgesi (Akdeniz, Ege, Karadeniz ve çevresi)
export const BOLGE = { latMin: 30, latMax: 47.5, lonMin: -6, lonMax: 42 };

export const MAX_FOTO = 3;
export const MAX_FOTO_BAYT = 400 * 1024; // çözülmüş hâli
export const MAX_GOVDE_BAYT = 2_000_000; // 3 × 400 KB base64 + JSON payı
export const MAX_KOY_ADI = 60;
export const MAX_NOT = 500;
export const MAX_ACIKLAMA = 300;
export const MAX_DERINLIK = 100;

export const SINIR = {
  uyeGunluk: 10, // üye kodu başına günlük gönderi
  ipGunluk: 30, // IP özeti başına günlük gönderi
  silIpGunluk: 5,
  bildirIpGunluk: 20,
  anindaIpGunluk: 3, // tek bildirimle anında gizletme (kişisel veri), IP özeti başına
  anindaToplamGunluk: 40,
  faydaliIpGunluk: 100,
  kayitSilIpGunluk: 50,
  aisIpGunluk: 3000, // AIS ekranı ~10 sn'de bir yeniler: ~8 saatlik kullanım
  bildirUyeGunluk: 20, // üye kodu başına günlük bildirim
  faydaliUyeGunluk: 100,
  toplamGunluk: 500, // tüm üyeler: günlük yeni kayıt (kötüye kullanım sigortası)
  dakikaOkuma: 100, // IP özeti başına dakikalık okuma (kayan pencere, DO belleği)
  dakikaYazma: 20, // IP özeti başına dakikalık yazma
  tasiIpGunluk: 10, // anahtar taşıma (IP özeti başına)
  incelemeHataIpGunluk: 20, // yanlış mağaza inceleme kodu denemesi (IP özeti başına)
  yoneticiHataIpGunluk: 10, // yanlış yönetici anahtarı denemesi (IP özeti başına)
};

// Depo kotası ve liste üst sınırı
export const MAX_KAYIT = 20000; // canlı depodaki toplam kayıt
export const MAX_LISTE = 5000; // GET /v1/kayitlar en fazla bu kadar (en yeniler)
// Fotoğraf piksel sınırı (başlıktan okunur; "piksel bombası" koruması)
export const MAX_FOTO_KENAR = 4096;
export const MAX_FOTO_PIKSEL = 16_777_216;

// Açık arşiv deposu (fotoğraf adresleri: raw.githubusercontent.com/<depo>/main/foto/...)
export const YAYIN_DEPO = "ugurraydemir-ux/rotahava-veri-merkezi";

export const KAYIT_ID_RE = /^\d{8}-[0-9a-f]{8}$/;
export const UYE_KODU_RE = /^[0-9a-f]{16}$/; // 64 bit; yayında yalnızca ilk 6 hane görünür

// Kayıt dosyalarında asla bulunmaması gereken anahtar adları (kişisel veri / kimlik)
export const YASAK_ANAHTAR_RE =
  /(cihaz|anahtar|^ip$|^ip_|_ip$|ip_?adres|e_?mail|e_?posta|^mail$|telefon|phone|^tel$|^ad_?soyad$|^isim$)/i;

export const ETIKET = {
  bildirim: "bildirim",
};

// Bildirimle otomatik gizleme: bu kadar farklı kişi bildirirse kayıt gizlenir.
// "kisisel_veri" nedeni tek bildirimde gizler (KVKK).
export const GIZLEME_ESIGI = 3;
