# İmzalı yazma istekleri (RotaHava Veri Merkezi)

Amaç: tekrar (replay) saldırısını ve gövdenin yolda değiştirilmesini önlemek. Okumalar (GET) imzalanmaz.

## Hangi istekler
Tüm `POST /v1/...` üye uç noktaları: `koy-kaydi`, `kayit-sil`, `sil`, `faydali`, `bildir`.
Gövdesinde `cihaz_anahtari` olmayan anonim `bildir` imzasız kabul edilir. Yönetici uçları kapsam dışı.

## Anahtar
`cihaz_anahtari` (mevcut, 64 küçük hex = 32 bayt) **Ed25519 tohumu (seed)** olarak kullanılır:
`anahtarCifti = Ed25519.fromSeed(hexDecode(cihaz_anahtari))`. Yeni anahtar üretilmez, kayıt gerekmez.

## Başlıklar
| Başlık | Değer |
|---|---|
| `X-RH-Zaman` | Unix zamanı, milisaniye, 13 hane (ör. `1766236800000`) |
| `X-RH-Nonce` | En az 16 rastgele bayt, base64url **dolgusuz** (22–128 karakter, `[A-Za-z0-9_-]`) |
| `X-RH-Imza` | 64 baytlık Ed25519 imzası, base64url **dolgusuz** (86 karakter) |

## İmzalanan metin (UTF-8, ayraç `\n`, sonda `\n` yok)
```
POST
/v1/koy-kaydi
<X-RH-Zaman>
<X-RH-Nonce>
<sha256(gövde baytları), küçük hex, 64 karakter>
```
- Yol: yalnız path, sorgu dizesi yok.
- Gövde: sunucuya **gönderilen baytların aynısı** (önce JSON'u bir kez dizgeye çevirin, aynı baytları hem özetleyin hem gönderin).

## Sunucu kuralları
- Zaman penceresi: sunucu saatine göre ±5 dakika (`zaman_disi`).
- Nonce: 10 dakika saklanır; aynı nonce ikinci kez → `nonce_tekrar`.
- Karşılaştırma sabit sürelidir. Hata nedenleri: `eksik_baslik`, `zaman_bicim`, `zaman_disi`, `nonce_bicim`,
  `imza_bicim`, `anahtar_yok`, `imza_hatali`, `nonce_tekrar`.
- Yanıt başlığı `X-RH-Imza-Durum`: `yok` | `gecerli` | `gecersiz:<neden>` (istemci testi için).

## Geçiş
- `IMZA_ZORUNLU = "false"` (şimdi): yalnız kaydedilir, hiçbir istek reddedilmez; eski APK'lar çalışır.
- `IMZA_ZORUNLU = "true"`: imzasız (cihaz_anahtari içeren) istek → 401 `{"kod":"imza_gerekli"}`,
  geçersiz imza → 401 `{"kod":"imza_gecersiz","neden":...}`. Uygulama `imza_gerekli` gelince "Lütfen güncelleyin" göstermeli.
- Uygulama, 401 `zaman_disi` alırsa saat farkını yanıtın `Date` başlığından düzeltip bir kez yeniden denemeli (yeni nonce ile).

## Örnek (JavaScript / WebCrypto)
```js
const pkcs8 = Uint8Array.from([0x30,0x2e,0x02,0x01,0x00,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x04,0x22,0x04,0x20, ...seed32]);
const k = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
const metin = ["POST", "/v1/faydali", zaman, nonce, sha256hex(govdeBayt)].join("\n");
const imza = b64url(await crypto.subtle.sign("Ed25519", k, new TextEncoder().encode(metin)));
```
Dart: `package:cryptography` → `Ed25519().newKeyPairFromSeed(seed32)`, `sign(utf8.encode(metin), keyPair: ...)`.
Başvuru uygulaması: `worker/src/imza.js` (`imzala`, `imzaMetni`, `govdeOzeti`).
