# RotaHava Veri Merkezi

RotaHava uygulamasının üyeleri, haritada işaretledikleri koylar hakkında bilgi paylaşır:
**derinlik, dip yapısı** (kum, çamur, kayalık, deniz çayırı, çakıl, karışık), **demir tutuculuğu**,
kısa **notlar** ve en fazla **3 fotoğraf**. Bu depo, bu bilgilerin toplandığı, denetlendiği ve
yayınlandığı açık veri merkezidir. Başka bir üye aynı koya gittiğinde önceki kayıtları
uygulamada görür.

Yayınlanan dosya: <https://ugurraydemir-ux.github.io/rotahava-veri-merkezi/index.json>

## Nasıl çalışır?

```
Uygulama ──► Cloudflare Worker ──► GİZLİ onay deposunda PR (rotahava-veri-merkezi-onay)
                                        │
                     Moderatör: Merge = ONAY  /  Close = RET
                                        │
              onay deposu main ──► aktar.yml ──► BU DEPO (kayitlar/, foto/)
                                                    │
                                   yayin.yml ──► GitHub Pages (index.json) ──► Uygulama
```

1. Üye uygulamada koy bilgisini girer ve gönderir.
2. Worker bilgiyi denetler (şema, konum, fotoğraf boyutu, EXIF, e-posta/telefon/bağlantı süzgeci).
3. **Otomatik içerik denetimi** (Cloudflare Workers AI, `@cf/meta/llama-4-scout-17b-16e-instruct`):
   her fotoğraf ve not incelenir. Alkol, uyuşturucu, şiddet/silah/kan, çıplaklık/cinsel içerik,
   nefret sembolü, yakından tanınabilir yüz veya okunabilir plaka varsa gönderi **hiç saklanmadan
   reddedilir** ve uygulama "Uygunsuz görsel reddedildi" / "Uygunsuz metin reddedildi" mesajını gösterir.
4. Temiz gönderi **gizli onay deposunda** `otomatik-onay` etiketli bir PR olur ve otomatik kontrol de
   yeşilse **2 dakika sonra kendiliğinden onaylanır**. Denetim emin olamazsa (hata, zaman aşımı,
   konu dışı fotoğraf) PR `elle-kontrol` etiketiyle moderatöre kalır.
5. Onaylanan kayıtlar `aktar.yml` ile bu depoya aktarılır (`kayitlar/` ve `foto/` ayna olarak
   eşitlenir; silinenler buradan da silinir). Bu depo **onaylanmamış içerik hiç almaz**.
6. Bu depoda `main` dalına her aktarımda `yayin.yml` iş akışı `index.json` dosyasını yeniden üretir.

Moderasyon, etiketler (`onay-bekliyor`, `silme-talebi`, `bildirim`) ve bildirimler gizli onay
deposundadır; ayrıntılar oradaki README'de.

## KVKK ve gizlilik

- **Kişisel veri yayınlanmaz.** Kayıtlarda ad, e-posta, telefon, IP adresi veya cihaz kimliği yoktur.
- Üyeler yalnızca **takma ad üye koduyla** görünür: `Üye #a1b2c3`. Kod, uygulamadaki rastgele
  cihaz anahtarından gizli bir anahtarla (HMAC) türetilir; koddan cihaz anahtarına geri dönülemez.
  Kayıt dosyalarında 16 haneli `uye_kodu` (silme talebinde doğru kişiyi bulmak için),
  `index.json` dosyasında yalnızca ilk 6 hane bulunur. Cihaz anahtarı hiçbir yerde saklanmaz.
- IP adresi saklanmaz. Kötüye kullanımı önlemek için yalnızca IP'nin günlük değişen bir özeti,
  **24 saat** ömürlü bir sayaçta tutulur.
- Fotoğraflar uygulamada **EXIF/konum bilgisinden arındırılır**; sunucu bunu tekrar denetler.
  Moderatör yüz, plaka ve tekne adı görünen fotoğrafları onaylamaz.
- Notlarda e-posta, telefon numarası veya internet bağlantısı varsa kayıt reddedilir.
- **Silme hakkı:** Üye, uygulamadaki "Verilerimi sil" seçeneğiyle tüm kayıtlarının ve fotoğraflarının
  silinmesini isteyebilir. Bu, gizli onay deposunda bir `silme-talebi` PR'ı açar; moderatör en geç
  30 gün içinde (tercihen hemen) birleştirir ve silme bu depoya da yansır. Bekleyen gönderiler
  otomatik kapatılır.
- **Reddedilen içerik** hiçbir zaman bu açık depoya gelmez; yalnızca gizli onay deposunda kalır
  ve dalı silinir.
- **Not:** Silinen kayıtlar yayından ve depodaki güncel dosyalardan kalkar; ancak git geçmişinde ve
  önceki commit'lerde izi kalabilir. Kişisel veri içerdiği anlaşılan bir içerik için geçmişin
  temizlenmesi gerekiyorsa GitHub Destek'ten (Support) "sensitive data removal" istenmelidir.
- Fotoğraf ve notlar otomatik denetim için Cloudflare Workers AI'da işlenir; denetim sonucu dışında
  hiçbir şey saklanmaz ve görseller günlüğe yazılmaz.
- Veriler Cloudflare (ABD) ve GitHub (ABD) sunucularında işlenir; üyeler gönderim sırasında
  yurt dışına aktarıma açık rıza verir.

## Lisans

- **Katkılar / veriler** (`kayitlar/`, `foto/`): [CC BY 4.0](LICENSE-VERI.md) — atıf:
  "RotaHava Veri Merkezi katkıcıları".
- **Kod** (`worker/`, `scripts/`, `.github/`): [MIT](LICENSE).

## Klasör yapısı

```
kayitlar/<geohash5>/<kayit_id>.json   Onaylanmış koy kayıtları (yaklaşık 5 km'lik hücrelere göre)
foto/<kayit_id>-<1..3>.webp|jpg       Kayıt fotoğrafları (en fazla 400 KB, EXIF yok)
scripts/lib/                          Ortak kurallar (şema, metin süzgeci, fotoğraf denetimi)
scripts/dogrula.mjs                   Tüm kayıt ve fotoğrafları denetler
scripts/indeks.mjs                    dist/index.json ve dist/foto/ üretir
worker/                               Cloudflare Worker (gönderi, silme, bildirim uç noktaları)
worker/KURULUM.md                     Kurulum rehberi (adım adım)
.github/workflows/yayin.yml           main → doğrula → GitHub Pages yayını
```

`kayitlar/` ve `foto/` klasörlerini elle değiştirmeyin: bir sonraki aktarımda gizli onay
deposunun içeriğiyle ezilir. `scripts/` klasörü onay deposunda da aynı tutulmalıdır.

### Kayıt dosyası örneği

```json
{
  "id": "20261219-0a1b2c3d",
  "lat": 36.12345,
  "lon": 27.12345,
  "koy_adi": "Kargı Koyu",
  "derinlik_m": 7.5,
  "dip": ["kum", "deniz_cayiri"],
  "tutuculuk": "iyi",
  "notlar": "Kuzey rüzgârına kapalı.",
  "tarih": "2026-07",
  "uye": "Üye #a1b2c3",
  "fotolar": ["foto/20261219-0a1b2c3d-1.webp"],
  "uye_kodu": "a1b2c3d4e5f60718",
  "olusturma": "2026-12-19",
  "riza_surum": "1.0"
}
```

`uye_kodu`, `olusturma` ve `riza_surum` alanları `index.json` dosyasına konmaz.

## Geliştirici

```bash
node scripts/dogrula.mjs .          # denetim
node scripts/indeks.mjs . dist      # yayın dosyası üret
cd worker && npm test               # Worker testleri (Node 20+)
```

API sözleşmesi ve kurulum: [`worker/KURULUM.md`](worker/KURULUM.md).
