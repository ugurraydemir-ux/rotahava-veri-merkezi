# Veri Merkezi Kurulum Rehberi (adım adım)

Bu rehber, uygulamadan gelen koy kayıtlarını GitHub'a ileten küçük sunucu programını
(**Cloudflare Worker**) kurmanız içindir. İki depo vardır:

- **rotahava-veri-merkezi** (AÇIK): kayıtlar ve fotoğraflar buraya **anında** yazılır (onay yok).
- **rotahava-veri-merkezi-onay** (GİZLİ): bildirim Issue'ları ve gizlenen kayıtların kopyaları
  (`gizlenen/`) burada durur; **Actions → Yönetim** ile geri yükleme / silme yapılır.

Teknik bilgi gerekmez; adımları sırayla
yapın. Toplam süre yaklaşık 30 dakika.

> ⚠️ **ÇOK ÖNEMLİ — GİZLİ BİLGİLER**
> Bu rehberde üç gizli bilgi vardır: **GitHub anahtarı (token)**, **HMAC gizli anahtarı** ve
> **yönetici anahtarı (ADMIN_TOKEN)**.
> Bunları **hiç kimseyle paylaşmayın**: sohbete (Claude dâhil), e-postaya, WhatsApp'a, ekran
> görüntüsüne veya herhangi bir dosyaya yazmayın. Yalnızca bu rehberde söylenen komut
> sorduğunda yapıştırın. Yanlışlıkla paylaşırsanız hemen iptal edip yenisini oluşturun.

**Terimler:**
- *Worker*: Cloudflare'in sizin yerinize 7/24 çalıştırdığı küçük program.
- *Terminal*: Komut yazdığınız pencere. Windows'ta Başlat menüsüne **PowerShell** yazıp açın.
- *Token*: Programın sizin adınıza GitHub'a yazabilmesi için verilen sınırlı yetkili anahtar.

---

## 0. Ön hazırlık (bir kez)

1. **Node.js** kurulu olmalı. Terminalde `node -v` yazıp Enter'a basın; `v20` veya üstü
   bir sürüm görmelisiniz. Görmüyorsanız <https://nodejs.org> adresinden **LTS** sürümünü kurun.
2. Bu depo bilgisayarınızda olmalı. Terminalde depo klasörüne, sonra `worker` klasörüne geçin:
   ```
   cd <depo-klasörü>\worker
   npm install
   ```
   `npm install` birkaç dakika sürebilir; sonunda hata (kırmızı "ERR") yoksa tamam.
   Sarı `npm warn install-scripts` uyarısı görebilirsiniz; normaldir, bir şey yapmayın.
3. **GitHub Pages'i açın (AÇIK depo):** github.com'da **rotahava-veri-merkezi** deposuna gidin → üstte **Settings** → solda **Pages** →
   "Build and deployment" altında **Source** kutusundan **GitHub Actions** seçin.
4. **GİZLİ depoda** (rotahava-veri-merkezi-onay):
   - **Etiket:** **Issues** → **Labels** → **New label** ile `bildirim` etiketini ekleyin.
   - **Dal otomatik silme (KVKK):** **Settings** → **General** → aşağı kaydırın → "Pull Requests"
     bölümünde **Automatically delete head branches** kutusunu işaretleyin. Ayrıca depodaki
     "Dal temizliği" iş akışı, reddedilen gönderilerin dallarını her hafta siler.

## 1. Ücretsiz Cloudflare hesabı açın

1. <https://dash.cloudflare.com/sign-up> adresine gidin.
2. E-posta ve parola girip **Sign up**'a tıklayın; e-postanıza gelen doğrulama bağlantısına tıklayın.
3. Ücretli plan sorulursa **Free** (ücretsiz) seçin. Alan adı (domain) eklemeniz **gerekmez**.

## 2. Sınırlı yetkili GitHub anahtarı (token) oluşturun

Bu token Worker'ın gizli anahtarı (`GITHUB_TOKEN`) olur. (v1'deki `YAYIN_TOKEN` artık kullanılmıyor.)

1. github.com'da sağ üstteki **profil fotoğrafınıza** tıklayın → **Settings**.
2. Sol menünün en altında **Developer settings**'e tıklayın.
3. Solda **Personal access tokens** → **Fine-grained tokens** → sağda **Generate new token**.
4. Formu şöyle doldurun:
   - **Token name:** `rotahava-veri-merkezi-worker`
   - **Expiration:** `Custom` → bir yıl sonrası bir tarih (takviminize hatırlatma koyun; süre
     dolunca uygulamadan gönderim durur ve bu adımı tekrarlamanız gerekir).
   - **Resource owner:** `ugurraydemir-ux`
   - **Repository access:** **Only select repositories** → listeden yalnızca şu ikisini seçin:
     **rotahava-veri-merkezi-onay** ve **rotahava-veri-merkezi**.
   - **Permissions** → **Repository permissions** bölümünü açın ve yalnızca şunları ayarlayın:
     - **Contents:** `Read and write`
     - **Issues:** `Read and write`
     - **Pull requests:** `Read and write` (v2'de gerekmez; eski token'da açık kalabilir)
     - **Metadata:** `Read-only` (kendiliğinden seçilir)
   - Başka hiçbir izni açmayın.
   - *Not:* Worker açık depoya yeni kayıtları ve fotoğrafları doğrudan yazar; gizli depoya
     bildirim Issue'larını ve gizlenen kayıtların kopyalarını yazar.
5. En altta **Generate token**'a tıklayın.
6. `github_pat_...` ile başlayan anahtar **yalnızca bir kez** görünür. Yanındaki kopyala
   simgesine tıklayın. Bu sayfayı **kapatmadan** önce iki yere yapıştıracaksınız:
   - **a) Onay deposunun Actions gizli anahtarı:** yeni sekmede github.com'da
     **rotahava-veri-merkezi-onay** → **Settings** → solda **Secrets and variables** → **Actions** →
     **New repository secret** → **Name:** `YAYIN_TOKEN` → **Secret:** token'ı yapıştırın →
     **Add secret**. Listede `YAYIN_TOKEN` görünüyorsa tamam.
   - **b) Worker:** 3.3 adımındaki `GITHUB_TOKEN` komutunda.
   Token'ı başka hiçbir yere kaydetmeyin, kimseyle paylaşmayın. (Kaybederseniz sorun değil:
   yenisini oluşturup iki yere tekrar yapıştırırsınız.)

## 3. Worker'ı kurun ve yayınlayın

Terminal `worker` klasöründeyken komutları **sırayla** yazın:

**3.1 Cloudflare'e giriş**
```
npx wrangler login
```
Tarayıcı açılır → **Allow** (İzin ver) tıklayın → terminale geri dönün.

**3.2 Hız sınırı deposunu (KV) oluşturun**
```
npx wrangler kv namespace create RATE
```
Çıktıda `id = "..."` şeklinde uzun bir kod görürsünüz. "Wrangler'ın sizin yerinize eklemesini
ister misiniz?" diye sorarsa **n** (hayır) yazın. Sonra `worker\wrangler.toml` dosyasını
Not Defteri ile açın ve `BURAYA_KV_ID_YAZIN` yazan yeri bu kodla değiştirip kaydedin
(tırnak işaretleri kalsın). *Bu kod gizli değildir.*

**3.3 GitHub anahtarını kaydedin**
```
npx wrangler secret put GITHUB_TOKEN
```
"Enter a secret value" sorduğunda 2. adımda kopyaladığınız anahtarı yapıştırıp (sağ tık veya
Ctrl+V) Enter'a basın. Ekranda görünmemesi normaldir.

**3.4 HMAC gizli anahtarını oluşturun ve kaydedin**

Önce rastgele bir gizli anahtar üretin:
```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
Çıkan 64 karakterlik kodu kopyalayın ve **parola yöneticinize** (ör. Bitwarden, 1Password)
"RotaHava HMAC_SECRET" adıyla kaydedin. Sonra:
```
npx wrangler secret put HMAC_SECRET
```
sorduğunda bu kodu yapıştırıp Enter'a basın.

> Bu anahtar **asla değiştirilmemeli**: değişirse üyelerin kodları değişir ve silme talepleri
> eski kayıtları bulamaz. Kaybetmeyin, paylaşmayın.

**3.5 Yayınlayın**
```
npx wrangler deploy
```
İlk seferde "workers.dev alt alan adı" (subdomain) seçmeniz istenebilir; kısa bir ad yazın
(ör. `rotahava`). İşlem bitince çıktıda şuna benzer bir adres görünür:
`https://rotahava-veri-merkezi.<alt-alan-adınız>.workers.dev`

## 4. Worker adresini bulun ve test edin

1. Adresi 3.5'teki çıktıdan kopyalayın. Kaybettiyseniz: <https://dash.cloudflare.com> →
   solda **Workers & Pages** → **rotahava-veri-merkezi** → **Settings** → **Domains & Routes**
   bölümündeki `workers.dev` adresi.
2. Tarayıcıda adresin sonuna `/v1/saglik` ekleyerek açın:
   `https://rotahava-veri-merkezi.<alt-alan-adınız>.workers.dev/v1/saglik`
3. Ekranda `{"ok":true}` görüyorsanız kurulum tamam. ✅
   Görmüyorsanız 3.5 adımını tekrar çalıştırın ve terminaldeki kırmızı mesajı geliştiriciye
   **gizli bilgi içermediğinden emin olarak** iletin.

## 5. Adresi geliştiriciye iletin

Yalnızca Worker adresini (ör. `https://rotahava-veri-merkezi.rotahava.workers.dev`)
geliştiriciye verin. Bu adres uygulamaya `VERI_MERKEZI_URL` olarak girilir.
Bu adres gizli değildir; **token ve HMAC anahtarı ise asla paylaşılmaz**.

---

## Nasıl çalışır? (v2 — anında yayın)

- Gönderi önce **içerik süzgecinden** geçer (Cloudflare Workers AI; ek kurulum gerekmez, `wrangler.toml`
  içindeki `[ai]` bölümü yeterli). Yalnızca alkol, uyuşturucu, şiddet, silah, kan, çıplaklık, cinsel
  içerik, nefret sembolü, yakın çekim tanınabilir yüz ve okunabilir plaka reddedilir.
  Deniz, tekne, koy, kasaba, liman ve su altı fotoğrafları serbesttir.
- Süzgeç hata verirse veya günlük ücretsiz kota (10.000 neuron, ~120–150 fotoğraf) biterse
  gönderi **yine yayınlanır**; iç kayıtta "denetlenemedi" işareti tutulur.
- Uygun gönderi **hemen yayındadır**: Worker fotoğrafı ve kayıt dosyasını açık deponun `main`
  dalına doğrudan yazar ve kaydı canlı depoya (Durable Object) ekler. Onay, PR veya zamanlayıcı yoktur.
- **Bildirimler:** 3 farklı üye bildirirse veya biri "kişisel veri" bildirirse kayıt otomatik gizlenir:
  açık depodan kaldırılır, kopyası gizli depoda `gizlenen/<kayıt-no>/` klasörüne taşınır ve size
  bir Issue açılır.

### Gizlenen kaydı geri yükleme veya bir kaydı silme (adım adım)

1. GitHub'da **rotahava-veri-merkezi-onay** deposunu açın → üstte **Actions** sekmesi.
2. Soldan **Yönetim** iş akışını seçin → sağda **Run workflow** düğmesi.
3. **islem** listesinden seçin:
   - `gizlileri-listele`: gizlenen kayıtları gösterir (kayıt no boş kalabilir),
   - `geri-yukle`: gizlenen kaydı tekrar yayına alır,
   - `sil`: kaydı her yerden kalıcı olarak siler.
4. **kayit_id** kutusuna kayıt numarasını yazın (ör. `20261219-612fc427`; Issue başlığında yazar).
5. Yeşil **Run workflow** → birkaç saniye sonra satır yeşil ✅ olur. Tıklayınca sonuç özette görünür.
6. İş bittiyse ilgili Issue'yu **Close issue** ile kapatın.

> Yönetim iş akışı, gizli depodaki `ADMIN_TOKEN` gizli anahtarını kullanır. Aynı değer Worker'da da
> kayıtlıdır (`npx wrangler secret put ADMIN_TOKEN`). Değiştirirseniz ikisini birlikte güncelleyin.

### Ücretsiz plan sınırları

- **Workers:** günde 100.000 istek; istek başına en fazla 50 alt istek (GitHub çağrısı).
- **Durable Objects (SQLite, ücretsiz):** günde 100.000 istek, 5 GB depolama — canlı kayıtlar,
  oylar, bildirimler ve hız sınırı sayaçları burada. Bu yüzden KV yazma sınırına takılmaz.
- **KV** (yalnızca eski sürümden kalan `RATE` bağı; v2 kullanmıyor): günde 1.000 yazma, 100.000 okuma.
  Canlı depo KV'ye taşınırsa her kayıt/oy/bildirim bir yazma olur; günde 1.000'i aşınca yazma durur.
- **GitHub API:** saatte 5.000 istek (bir kayıt ≈ 6–8 istek).
- **Workers AI:** günde 10.000 neuron.

## AIS gemi izleme (/v1/ais)

- **Kaynak:** Open Waters AIS (https://ais.openwaters.io), REST yoklama. Worker, RotaHava'ya ait **ayrı** bir kişisel
  anahtarı ilk istekte kendisi alır (POST /v1/keys, Ed25519 imzalı) ve Durable Object deposunda saklar; anahtar
  geçersiz olursa (401) yenisini alır. Kimsenin anahtar yapıştırması gerekmez. Başka bir ürünün (ör. AIS-Takip)
  anahtarı kullanılmaz. İstersek elle anahtar da verilebilir: `npx wrangler secret put OPENWATERS_TOKEN`.
- ⚠️ **Ticari kullanım:** Open Waters'ın ücretsiz kişisel katmanı **ticari olmayan** kullanım içindir. RotaHava
  mağazaya (ücretli Pro/Premium ile) çıkmadan önce ücretli **Region** veya **World** planına geçilmelidir
  (partner anahtarı `OPENWATERS_TOKEN` olarak girilir; kod değişmez).
- ⚠️ **Kaynak koşulları:** Ege'deki kayıtların çoğu `aishub` kaynaklıdır. AISHub, 1 Ocak 2027'den itibaren ham konumların
  başkalarına aktarılmasını yasaklıyor (atıflı gösterime izin veriyor); bu tarihten önce koşullar yeniden kontrol edilmeli.
  `aisstream` kayıtları (yeniden kullanım koşulu yok) `AIS_HARIC_KAYNAKLAR` ile yayından çıkarılır.
- **Uç noktalar:**
  - `GET /v1/ais?bbox=minLat,minLon,maxLat,maxLon`: görünümdeki gemiler. Görünüm hizmet bölgesine kırpılır;
    400 derece² sınırını aşarsa merkezden küçültülür (`kesildi: true`). Kutu 0,25° ızgaraya yuvarlanır ve 50 sn
    önbellekte tutulur: aynı bölgeye bakan tüm kullanıcılar tek kaynak isteğini paylaşır.
  - `GET /v1/ais/gemi/{mmsi}`: ayrıntı (bayrak, draft, en yakın yer, sınıf A/B…), 20 sn önbellek.
  - `GET /v1/ais/iz/{mmsi}`: son 24 saatlik iz, en fazla 300 nokta `[lat, lon, zaman, sog]`, 60 sn önbellek.
  - `GET /v1/ais/ara?q=…&around=lat,lon`: ada veya MMSI başına göre arama (en az 2 karakter, en fazla 50 sonuç).
- **Atıflar:** her yanıtta `atiflar` listesi vardır (kayıtların kaynağına göre: Open Waters, AISHub, gönüllü veri tabanı
  ODbL, Kystverket NLOD 2.0, Digitraffic CC BY 4.0). Uygulama bunları AIS ekranında göstermelidir. Her gemi kaydında
  `kaynak` alanı lisans gereği taşınır.
- **Sınırlar:** kaynağa dakikada en fazla 50 istek (Open Waters kişisel sınırı 60); dolarsa önbellekteki son veri
  (≤10 dk) döner, o da yoksa `429` (`Retry-After: 10`). IP başına günde 3.000 istek. 30 dakikadan eski konumlar
  gösterilmez; yanıt başına en fazla 1.500 gemi.
- **Deneme verisi:** `?ornek=1` tüm AIS uçlarında Bodrum çevresindeki 20 sahte gemiyi kullanır (MMSI 999…, gerçek değil).
- **Hatalar:** `503 ais_kaynak_yok` (sağlayıcı yok veya anahtar alınamadı), `502 ais_kaynak_hatasi`, `400`, `404`, `429`.
- AIS verisi depoya yazılmaz; yalnızca kısa süreli bellek önbelleğinde tutulur.

## Sık sorulanlar

- **Güncelleme nasıl yapılır?** Kod değişince `worker` klasöründe `npx wrangler deploy` yeter.
- **Token süresi dolarsa?** 2. adımı tekrarlayın ve yeni token'ı `npx wrangler secret put GITHUB_TOKEN`
  ile Worker'a girin. Token'ın **iki depoda da** "Contents: Read and write" ve gizli depoda
  "Issues: Read and write" yetkisi olmalıdır.
- **Token sızdıysa?** GitHub → Settings → Developer settings → Fine-grained tokens → ilgili
  token → **Delete**. Sonra yenisini oluşturup 2.6 (a ve b) adımlarını tekrarlayın.
- **Ücret?** Cloudflare Workers ücretsiz planı günde 100.000 isteğe kadar ücretsizdir.
- **Kayıt uygulamada görünmüyor?** Canlı liste: Worker adresinin sonuna `/v1/kayitlar` ekleyip açın.
  Orada varsa sorun uygulamadadır. Yedek liste (Pages) açık depoda "Yayın" iş akışıyla birkaç
  dakikada güncellenir.
- **Silinen fotoğraf adresi hâlâ açılıyor?** raw.githubusercontent.com birkaç dakika önbellekte tutar.

## API özeti (geliştirici için, v2)

| Uç nokta | Gövde | Yanıt |
|---|---|---|
| `POST /v1/koy-kaydi` | koy kaydı (`derinlik_m`, `dip` isteğe bağlı; foto/derinlik/dip'ten en az biri) | `201 {"kayit_id","durum":"yayinda","kayit":{…}}`, `422 {"hata","kod":"uygunsuz_gorsel"\|"uygunsuz_metin","neden"}`, `400`, `413`, `429` |
| `GET /v1/kayitlar[?lat=&lon=&r=]` | — (`r` metre) | `200 {"surum":2,"olusturma","kayitlar":[…]}` (`Cache-Control: max-age=60`) |
| `POST /v1/kayit-sil` | `{"kayit_id","cihaz_anahtari"}` | `200 {"durum":"silindi"}`, `403 {"hata":"Bu kayıt size ait değil"}`, `404` |
| `POST /v1/sil` | `{"cihaz_anahtari"}` | `200 {"durum":"silindi","adet":n}` |
| `POST /v1/bildir` | `{"kayit_id","neden","aciklama","cihaz_anahtari"?}` | `202 {"durum":"alindi"}`, `404` |
| `POST /v1/faydali` | `{"kayit_id","cihaz_anahtari"}` | `200 {"faydali":n,"benim":bool}` (aç/kapa) |
| `GET /v1/saglik` | — | `200 {"ok":true}` |
| `GET /v1/ais?bbox=…` · `/v1/ais/gemi/{mmsi}` · `/v1/ais/iz/{mmsi}` · `/v1/ais/ara?q=` | — (bkz. "AIS gemi izleme") | `200`, `400`, `404`, `429`, `502 ais_kaynak_hatasi`, `503 {"hata":"AIS veri kaynağı tanımlı değil","kod":"ais_kaynak_yok"}` |
| `/v1/yonetim/*` | `Authorization: Bearer <ADMIN_TOKEN>` | `geri-yukle`, `sil`, `gizliler`, `ice-aktar` |

Kayıt biçimi: `{"id","lat","lon","koy_adi","derinlik_m"(null olabilir),"dip"([] olabilir),"tutuculuk",
"notlar","tarih":"YYYY-MM","uye":"Üye #<6 hane>","fotolar":[tam https adresleri],"faydali","olusturma":"YYYY-MM-DD"}`.
16 haneli üye kodu, cihaz anahtarı ve IP hiçbir yanıtta yer almaz.

Hatalar her zaman `{"hata":"<Türkçe mesaj>"}` biçimindedir.
