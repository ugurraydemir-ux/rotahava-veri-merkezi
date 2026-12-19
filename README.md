# RotaHava Veri Merkezi

RotaHava uygulamasının üyeleri, haritada işaretledikleri koylar hakkında bilgi paylaşır:
**derinlik, dip yapısı** (kum, çamur, kayalık, deniz çayırı, çakıl, karışık), **demir tutuculuğu**,
kısa **notlar** ve en fazla **3 fotoğraf**. Bu depo, bu bilgilerin arşivlendiği açık veri
merkezidir. Başka bir üye aynı koya gittiğinde önceki kayıtları
uygulamada görür.

- Canlı liste (uygulama bunu kullanır): `GET https://rotahava-veri-merkezi.rotahava-veri-merkezi-worker.workers.dev/v1/kayitlar`
- Yedek liste (GitHub Pages): <https://ugurraydemir-ux.github.io/rotahava-veri-merkezi/index.json>
- Fotoğraflar: `https://raw.githubusercontent.com/ugurraydemir-ux/rotahava-veri-merkezi/main/foto/<kayit_id>-<n>.jpg`

## Nasıl çalışır? (v2: anında yayın, onay yok)

```
Uygulama ──► Cloudflare Worker ──► içerik süzgeci (Workers AI)
                  │                     │ uygunsuz → 422, hiçbir şey saklanmaz
                  │                     ▼ uygun
                  ├──► BU DEPO main (kayitlar/, foto/)  ──► yayin.yml ──► Pages (yedek index.json)
                  └──► canlı depo (Durable Object) ──► GET /v1/kayitlar ──► Uygulama
```

1. Üye uygulamada koy bilgisini girer ve gönderir. Fotoğraf, derinlik veya dip yapısından
   **en az biri** yeterlidir; diğer alanlar isteğe bağlıdır.
2. Worker bilgiyi denetler (şema, konum, fotoğraf boyutu, EXIF, e-posta/telefon/bağlantı süzgeci).
3. **İçerik süzgeci** (Cloudflare Workers AI, `@cf/meta/llama-4-scout-17b-16e-instruct`):
   yalnızca alkol, uyuşturucu, şiddet, silah, kan, çıplaklık, cinsel içerik, nefret sembolü,
   yakından tanınabilir yüz veya okunabilir plaka **açıkça** görülürse gönderi reddedilir ve
   uygulama "Uygunsuz görsel reddedildi" mesajını gösterir. Deniz, tekne, koy, plaj, kıyı, kasaba,
   liman, marina ve su altı fotoğrafları serbesttir. Süzgeç hata verirse veya kotası biterse
   gönderi yine kabul edilir (iç kayıtta "denetlenemedi" işareti tutulur).
4. Uygun gönderi **anında yayındadır**: fotoğraf ve kayıt dosyası bu deponun `main` dalına
   doğrudan yazılır, kayıt canlı listeye eklenir (birkaç saniye). Onay beklenmez.
5. **Topluluk denetimi:** Üyeler bir kaydı bildirebilir. **3 farklı** bildirimde (veya tek bir
   "kişisel veri" bildiriminde) kayıt otomatik gizlenir: bu depodan kaldırılır, kopyası gizli
   depoya (`rotahava-veri-merkezi-onay`, `gizlenen/<id>/`) taşınır ve orada bir Issue açılır.
   Yönetici kaydı geri yükleyebilir veya tamamen silebilir (gizli depoda **Actions → Yönetim**).
6. Üyeler yararlı buldukları kayda **"Faydalı"** oyu verebilir (üye başına bir oy, geri alınabilir).

## KVKK ve gizlilik

- **Kişisel veri yayınlanmaz.** Kayıtlarda ad, e-posta, telefon, IP adresi veya cihaz kimliği yoktur.
- Üyeler yalnızca **takma ad üye koduyla** görünür: `Üye #a1b2c3`. Kod, uygulamadaki rastgele
  cihaz anahtarından gizli bir anahtarla (HMAC) türetilir; koddan cihaz anahtarına geri dönülemez.
  Açık depoda ve API yanıtlarında yalnızca ilk 6 hane bulunur; tam kod (16 hane) yalnızca
  Worker'ın canlı deposunda, "kaydı sil" ve "Verilerimi sil" eşleştirmesi için tutulur.
  Cihaz anahtarı hiçbir yerde saklanmaz.
- IP adresi saklanmaz. Kötüye kullanımı önlemek için yalnızca IP'nin günlük değişen bir özeti,
  **24 saat** ömürlü bir sayaçta tutulur.
- Fotoğraflar uygulamada **EXIF/konum bilgisinden arındırılır**; sunucu bunu tekrar denetler.
- Notlarda e-posta, telefon numarası veya internet bağlantısı varsa kayıt reddedilir.
- **Silme hakkı:** Üye kendi kaydını uygulamadan tek tek silebilir; "Verilerimi sil" seçeneği ise
  tüm kayıtlarını ve fotoğraflarını **anında** siler (canlı listeden, bu depodan ve gizli depodaki
  kopyalardan).
- Kişisel veri içerdiği bildirilen kayıt **tek bildirimde** yayından kaldırılır.
- **Not:** Silinen kayıtlar yayından ve depodaki güncel dosyalardan kalkar; ancak git geçmişinde ve
  önceki commit'lerde izi kalabilir. raw.githubusercontent.com önbelleği nedeniyle silinen bir
  fotoğrafın adresi birkaç dakika daha açılabilir. Kişisel veri içerdiği anlaşılan bir içerik için geçmişin
  temizlenmesi gerekiyorsa GitHub Destek'ten (Support) "sensitive data removal" istenmelidir.
- Fotoğraf ve notlar otomatik denetim için Cloudflare Workers AI'da işlenir; denetim sonucu dışında
  hiçbir şey saklanmaz ve görseller günlüğe yazılmaz.
- Veriler Cloudflare (ABD) ve GitHub (ABD) sunucularında işlenir; üyeler gönderim sırasında
  yurt dışına aktarıma açık rıza verir.

## AIS gemi izleme

Worker ayrıca `/v1/ais` uç noktalarını sunar (uygulamadaki "AIS ekranı"). Kaynak: **Open Waters AIS**
(https://openwaters.io/ais/). AIS verisi bu depoya yazılmaz ve kalıcı saklanmaz. Uygulamada şu atıflar gösterilir:
"AIS verisi: Open Waters AIS" ve yanıttaki `atiflar` listesi (ör. "Data: AISHub contributors", "Contains information
from the Open Waters AIS volunteer database, available under the Open Database License (ODbL) 1.0").
Ayrıntı: [`worker/KURULUM.md`](worker/KURULUM.md).

## Lisans

- **Katkılar / veriler** (`kayitlar/`, `foto/`): [CC BY 4.0](LICENSE-VERI.md) — atıf:
  "RotaHava Veri Merkezi katkıcıları".
- **Kod** (`worker/`, `scripts/`, `.github/`): [MIT](LICENSE).

## Klasör yapısı

```
kayitlar/<geohash5>/<kayit_id>.json   Yayındaki koy kayıtları (yaklaşık 5 km'lik hücrelere göre)
foto/<kayit_id>-<1..3>.webp|jpg       Kayıt fotoğrafları (en fazla 400 KB, EXIF yok)
scripts/lib/                          Ortak kurallar (şema, metin süzgeci, fotoğraf denetimi)
scripts/dogrula.mjs                   Tüm kayıt ve fotoğrafları denetler
scripts/indeks.mjs                    yedek dist/index.json ve dist/foto/ üretir
worker/                               Cloudflare Worker (kayıt, liste, silme, bildirim, faydalı)
worker/KURULUM.md                     Kurulum rehberi (adım adım)
.github/workflows/yayin.yml           main → doğrula → GitHub Pages (yedek) yayını
```

`kayitlar/` ve `foto/` klasörlerini elle değiştirmeyin: Worker'ın canlı deposuyla uyumsuz kalır.
Kayıt silmek veya geri yüklemek için gizli depodaki **Yönetim** iş akışını kullanın.
`scripts/lib/` ve `scripts/dogrula.mjs` gizli depoda da aynı tutulur.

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
  "olusturma": "2026-12-19",
  "riza_surum": "1.0"
}
```

`derinlik_m` boş (`null`), `dip` boş liste olabilir. API ve `index.json` biçiminde
`fotolar` tam adres (https), ayrıca `faydali` (oy sayısı) bulunur; `riza_surum` yer almaz.

## Geliştirici

```bash
node scripts/dogrula.mjs .          # denetim
node scripts/indeks.mjs . dist      # yayın dosyası üret
cd worker && npm test               # Worker testleri (Node 20+)
```

API sözleşmesi ve kurulum: [`worker/KURULUM.md`](worker/KURULUM.md).
