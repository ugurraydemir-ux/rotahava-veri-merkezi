# İmzalı yazma istekleri — açık anahtar modeli (RotaHava Veri Merkezi)

Sürüm 2 (APK 21). Önceki "tohumla imza" taslağının yerine geçer.
Amaç: cihazın gizli anahtarı telefondan **hiç çıkmaz**; tekrar (replay) ve gövde değiştirme engellenir.

## Anahtar
- Tohum: mevcut `cihaz_anahtari` (64 küçük hex = 32 bayt). Telefonda kalır.
- `anahtarCifti = Ed25519.fromSeed(hexDecode(cihaz_anahtari))`
  (Dart: `Ed25519().newKeyPairFromSeed(seed32)`, `package:cryptography`).
- Açık anahtar: 32 bayt, base64url **dolgusuz** (43 karakter).
- Sunucu üye kimliği: `HMAC(HMAC_SECRET, "acik|" + açıkAnahtar)` ilk 16 hex (dışarıdan hesaplanamaz; dışarı verilmez).

## Hangi istekler
Tüm üye `POST`'ları: `/v1/koy-kaydi`, `/v1/kayit-sil`, `/v1/sil`, `/v1/faydali`, `/v1/bildir`, `/v1/anahtar-tasi`.
GET istekleri imzalanmaz. Anonim `bildir` (kimliksiz) imzasız gönderilebilir.
**İmzalı isteğin gövdesinde `cihaz_anahtari` OLMAZ** (varsa 400). Tek istisna: `/v1/anahtar-tasi`.

## Başlıklar
| Başlık | Değer |
|---|---|
| `X-RH-Acik` | Açık anahtar, base64url dolgusuz (43 karakter) |
| `X-RH-Zaman` | Unix zamanı, ms, 13 hane |
| `X-RH-Nonce` | ≥16 rastgele bayt, base64url dolgusuz (22–128 karakter, `[A-Za-z0-9_-]`) |
| `X-RH-Imza` | Ed25519 imzası (64 bayt), base64url dolgusuz (86 karakter) |

## İmzalanan metin (UTF-8, `\n` ile, sonda `\n` yok)
```
POST
/v1/faydali
<X-RH-Zaman>
<X-RH-Nonce>
<sha256(gönderilen gövde baytları), küçük hex>
```
Yol: yalnız path. Gövde: JSON'u bir kez dizgeye çevirin; aynı baytları hem özetleyin hem gönderin.

## Sunucu kuralları
- Doğrulama: `crypto.subtle.verify("Ed25519", açıkAnahtar, imza, metin)`.
- Zaman ±5 dk; nonce 10 dk saklanır, tekrar → `nonce_tekrar`. Her istekte (yeniden denemede de) yeni nonce.
- İmza başlığı varsa ve geçersizse **her kipte** 401 `{"kod":"imza_gecersiz","neden":...}`.
  Nedenler: `eksik_baslik`, `zaman_bicim`, `zaman_disi`, `nonce_bicim`, `imza_bicim`, `acik_bicim`, `imza_hatali`, `nonce_tekrar`.
- Yanıt başlığı `X-RH-Imza-Durum`: `yok` | `gecerli` | `gecersiz:<neden>`.

## Taşıma (eski kayıtların sahipliği) — `POST /v1/anahtar-tasi`
- APK 21 ilk açılışta **bir kez** gönderir: gövde `{"cihaz_anahtari":"<eski 64 hex>"}`, yeni anahtarla imzalı.
- Sunucu eski üyenin tüm kayıtlarını ve faydalı oylarını yeni kimliğe bağlar. Yanıt `200 {"durum":"tasindi","adet":n}`.
- Tekrarı zararsızdır (`adet: 0`). Eski anahtar başka bir açık anahtara taşınmışsa 409.
- Taşımadan sonra o eski `cihaz_anahtari` ile gelen istekler 401 `{"kod":"anahtar_tasindi"}`.
- Uygulama 200 (veya 409 dışı başarı) alınca "taşındı" bayrağını saklar ve bir daha göndermez.
- Not: taşınan üyenin herkese açık etiketi ("Üye #xxxxxx") API'de yeni koda göre değişir; GitHub arşivindeki eski kayıt dosyaları eski etiketi korur.

## Geçiş
- `IMZA_ZORUNLU = "false"` (şimdi): eski APK'lar (gövdede `cihaz_anahtari`, imzasız) çalışır; imzalı istekler tam doğrulanır.
- `IMZA_ZORUNLU = "true"`: gövdesinde `cihaz_anahtari` olan her istek (taşıma hariç) 401 `{"kod":"imza_gerekli"}` → uygulama "Lütfen güncelleyin" göstermeli.
- `zaman_disi` alınırsa saat farkını yanıtın `Date` başlığından düzeltip yeni nonce ile bir kez yeniden deneyin.
- 429 (`Retry-After: 60`): IP başına dakikada 100 okuma / 20 yazma; geri çekilin.

Başvuru uygulaması: `worker/src/imza.js` (`acikAnahtar`, `imzala`, `imzaMetni`, `govdeOzeti`), testler `worker/test/imza.test.js`.
