# Veri Merkezi Kurulum Rehberi (adım adım)

Bu rehber, uygulamadan gelen koy kayıtlarını GitHub'a ileten küçük sunucu programını
(**Cloudflare Worker**) kurmanız içindir. İki depo vardır:

- **rotahava-veri-merkezi-onay** (GİZLİ): gönderiler burada onay bekler; siz burada onaylar/reddedersiniz.
- **rotahava-veri-merkezi** (AÇIK): yalnızca onaylanan kayıtlar buraya aktarılır ve yayınlanır.
 Teknik bilgi gerekmez; adımları sırayla
yapın. Toplam süre yaklaşık 30 dakika.

> ⚠️ **ÇOK ÖNEMLİ — GİZLİ BİLGİLER**
> Bu rehberde iki gizli bilgi oluşturacaksınız: **GitHub anahtarı (token)** ve **HMAC gizli anahtarı**.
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
4. **GİZLİ onay deposunda** (rotahava-veri-merkezi-onay):
   - **Etiketler:** **Issues** → **Labels** → **New label** ile şu üçünü ekleyin:
     `onay-bekliyor`, `silme-talebi`, `bildirim`.
   - **Dal otomatik silme (KVKK):** **Settings** → **General** → aşağı kaydırın → "Pull Requests"
     bölümünde **Automatically delete head branches** kutusunu işaretleyin. Ayrıca depodaki
     "Dal temizliği" iş akışı, reddedilen gönderilerin dallarını her hafta siler.

## 1. Ücretsiz Cloudflare hesabı açın

1. <https://dash.cloudflare.com/sign-up> adresine gidin.
2. E-posta ve parola girip **Sign up**'a tıklayın; e-postanıza gelen doğrulama bağlantısına tıklayın.
3. Ücretli plan sorulursa **Free** (ücretsiz) seçin. Alan adı (domain) eklemeniz **gerekmez**.

## 2. Sınırlı yetkili GitHub anahtarı (token) oluşturun

Tek bir token iki iş görür: Worker'ın gizli anahtarı (`GITHUB_TOKEN`) ve onay deposunun
aktarım anahtarı (`YAYIN_TOKEN`).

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
     - **Pull requests:** `Read and write`
     - **Metadata:** `Read-only` (kendiliğinden seçilir)
   - Başka hiçbir izni açmayın.
   - *Not:* GitHub bu izinleri seçilen iki depoya aynı şekilde uygular. Worker açık depoya
     yalnızca okumak için erişir; açık depoya yazan tek şey onay deposundaki aktarım iş akışıdır.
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

## Otomatik denetim ve 2 dakikalık otomatik onay

- Worker her fotoğrafı ve notu Cloudflare Workers AI ile denetler (ek kurulum gerekmez; `wrangler.toml`
  içindeki `[ai]` bölümü yeterli). Uygunsuz içerik anında reddedilir, hiçbir yere kaydedilmez.
- Temiz gönderiler onay deposunda `otomatik-onay` etiketiyle açılır. Worker her dakika çalışan bir
  zamanlayıcıyla (`[triggers] crons`) 2 dakikayı dolduran ve otomatik kontrolü yeşil olan PR'ları
  kendisi birleştirir. **Silme talepleri** de aynı şekilde 2 dakika sonra kendiliğinden onaylanır.
- `elle-kontrol` etiketli PR'lar asla otomatik onaylanmaz; siz Merge veya Close yaparsınız.
- **Durdurmak isterseniz:** 2 dakika dolmadan PR'ı kapatın (Close) veya `otomatik-onay` etiketini kaldırın.
  **Sonradan geri almak için:** birleşmiş PR'ı açın → **Revert** düğmesi → açılan PR'ı Merge edin;
  kayıt birkaç dakika içinde yayından kalkar.
- Onay deposunda `otomatik-onay` ve `elle-kontrol` etiketleri de bulunmalıdır (Issues → Labels).
- Ücretsiz Workers AI kotası günde 10.000 "neuron"dur; bir fotoğraf denetimi yaklaşık 50–80 neuron
  harcar (günde ~120–150 fotoğraf). Kota biterse gönderiler reddedilmez, `elle-kontrol` olarak size gelir.
- Zamanlayıcı yeni yayınlandıktan sonra ilk çalışması birkaç dakika sürebilir.

## Sık sorulanlar

- **Güncelleme nasıl yapılır?** Kod değişince `worker` klasöründe `npx wrangler deploy` yeter.
- **Token süresi dolarsa?** 2. adımı tekrarlayın: yeni token'ı hem onay deposundaki `YAYIN_TOKEN`
  gizli anahtarına (aynı adla **Update**) hem de `npx wrangler secret put GITHUB_TOKEN` ile Worker'a girin.
- **Token sızdıysa?** GitHub → Settings → Developer settings → Fine-grained tokens → ilgili
  token → **Delete**. Sonra yenisini oluşturup 2.6 (a ve b) adımlarını tekrarlayın.
- **Ücret?** Cloudflare Workers ücretsiz planı günde 100.000 isteğe kadar ücretsizdir.
- **Onayladığım kayıt yayında görünmüyor?** Onay deposunda **Actions** sekmesinde "Yayına aktar",
  açık depoda "Yayın" iş akışının yeşil olduğunu kontrol edin. Kırmızıysa `YAYIN_TOKEN`'ı kontrol edin.

## API özeti (geliştirici için)

| Uç nokta | Gövde | Yanıt |
|---|---|---|
| `POST /v1/koy-kaydi` | koy kaydı (bkz. README) | `202 {"kayit_id","durum":"onay-bekliyor"}`, `400`, `413`, `429` |
| `POST /v1/sil` | `{"cihaz_anahtari"}` | `202 {"durum":"silme-onay-bekliyor"\|"kayit-yok"\|"bekleyen-gonderiler-kapatildi"}` |
| `POST /v1/bildir` | `{"kayit_id","neden","aciklama"}` | `202 {"durum":"alindi"}` |
| `GET /v1/saglik` | — | `200 {"ok":true}` |

Hatalar her zaman `{"hata":"<Türkçe mesaj>"}` biçimindedir.
