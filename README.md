<p align="center"><img src="build/icon.png" width="96" alt="AgentDock"></p>

# AgentDock

AgentDock, aynı proje üzerinde birden fazla yapay zekâ kodlama aracını yan yana çalıştırabileceğiniz bir masaüstü uygulamasıdır. Codex, Claude Code, Gemini CLI, Antigravity, OpenCode veya kendi komut satırı aracınızı ayrı panellerde açabilir, her birine doğrudan görev verebilirsiniz.

Örneğin bir panelde Codex ile bir özellik geliştirirken diğerinde Claude Code ile testleri hazırlayabilirsiniz. Değişiklikleri ayrı tutmak için Git worktree kullanabilir, ajanlar arasında dosya ve mesaj paylaşmak için **Liman**’ı açabilirsiniz.

## Kaynak koddan hızlı başlangıç

macOS üzerinde Git, güncel bir Node.js LTS sürümü, npm ve kullanacağınız en az bir CLI kurulu olmalıdır.

```bash
npm ci
npm run dev
```

Uygulamada proje klasörünüzü seçin. **Ajan ekle** ile bir CLI seçip oturum açın ve ilk görevinizi ilgili panele yazın.

## macOS paketi

Kurulum paketleri bu depoya dahil değildir. Apple Silicon Mac üzerinde `npm run dist` ile DMG oluşturabilirsiniz.

`release/AgentDock-0.6.0-arm64.dmg` dosyasını açıp AgentDock'u Applications klasörüne sürükleyin. Apple Silicon ve macOS 13 gerekir.

Uygulama Apple tarafından onaylı (notarize) değildir. DMG'yi internetten veya AirDrop ile başka bir Mac'e taşırsanız macOS ilk açılışı engeller; Sistem Ayarları > Gizlilik ve Güvenlik bölümünden "Yine de Aç" deyin.

## CLI girişleri

AgentDock her CLI'nın kendi oturumunu kullanır. En kolayı: "Ajan ekle" penceresinde CLI'yı seçip giriş düğmesine basın; komut uygulamanın terminalinde doğru yolla çalışır. CLI PATH'inizdeyse terminalden de girebilirsiniz:

| CLI | Giriş |
|---|---|
| Claude Code | `claude auth login` |
| Codex | `codex login` |
| Gemini CLI | `gemini` komutunu açıp giriş yapın |
| OpenCode | `opencode auth login` |

Dilerseniz ajan eklerken API anahtarı girebilirsiniz; macOS Keychain ile şifrelenir. Uygulamayı yeniden derlerseniz Keychain yeniden izin isteyebilir.

## Kullanım limitleri

Codex, Antigravity ve Claude Code ajanlarının başlığında abonelik limiti görünür, örneğin "5 sa %10 hafta %24". Üzerine tıklayınca bütün pencereler ve yenilenme saatleri açılır. Değerler CLI'ların kendisinden okunur: Codex ve Antigravity'ye her görevden sonra ve 5 dakikada bir sorulur, Claude Code limiti görev sırasında kendisi bildirir. Bir limit %80'i geçince ve dolunca uyarı çıkar. Gemini CLI ve OpenCode bu bilgiyi vermez; API anahtarıyla kullanılan ajanlarda abonelik limiti yoktur.

## Bildirimler

Bir ajan işini bitirince veya hata verince, o ajanı görmüyorsanız sistem bildirimi gelir: başka bir uygulamadaysanız, başka bir projedeyseniz ya da ajanın paneli kapalı veya arkadaysa. Bildirime tıklayınca ajanın paneli açılır. Sırada mesaj varsa yalnızca sonuncusu bitince haber verir; sizin durdurduğunuz görev için bildirim çıkmaz. Bildirim gelmiyorsa Sistem Ayarları > Bildirimler > AgentDock iznini açın.

## Liman: dosya ve mesaj aktarımı

Ajanların buluştuğu yerin adı Liman'dır (sağ üstteki çapa simgesi). Dosyalar ve ajanlar arası mesajlar orada durur. Ajanlar onu yalnızca siz isteyince kullanır:

- "Şu afişi üret, limana at."
- "Limandaki afişi al, ana sayfaya koy."
- "Limandan Gemini'ye şunu sor: ..." Soru, siz Liman > Mesajlar bölümünde onaylayınca iletilir.

Adı Ayarlar > Ortak yerin adı alanından değiştirebilirsiniz. Liman paneline dosya sürükleyebilirsiniz. Mesaj kutusuna yapıştırdığınız veya bıraktığınız görsel ve dosyalar Liman'a girmez; yalnızca o sohbete eklenir ve o ajana gider. Dosyalar uygulama verisinde durur, git deponuza girmez. Dosya sınırı 50 MB.

## Windows

Windows için x64 kurulum paketi oluşturma komutu `npm run dist:win`. Hazır Windows dağıtımında `AgentDock-Kurulum-0.6.0-x64.exe` dosyasına çift tıklayın. Yanındaki `BENİ OKU.txt` gerekenleri anlatır (Git for Windows ve en az bir CLI). Windows'ta Seatbelt olmadığı için AgentDock sandbox kuramaz; arayüz bunu ajan ayarlarında söyler. Windows sürümü macOS'ta çapraz derlendi, gerçek bir Windows bilgisayarda henüz denenmedi.

## Geliştirme

```bash
npm install
npm run dev            # geliştirme
npm test               # birim testler
npm run test:e2e       # gerçek Electron penceresi, test ajanıyla
npm run test:live      # kurulu gerçek CLI'lar; kota harcar
npm run dist           # release/ altında .app ve .dmg
npm run test:packaged  # DMG'deki uygulama, gerçek Codex ve Antigravity; kota harcar
```

## Bilinen sınırlar

- Codex kendi sandbox'ıyla çalışır. Yasaklı yollar Codex'te yalnızca komut metninden denetlenir; okumayı çekirdek düzeyinde engellemez. Diğer ajanlarda `sandbox-exec` engeller.
- ACP konuşmayan özel CLI'larda ("tek seferlik" bağlantı) adım adım izin ve ajanlar arası mesaj yoktur.
- Klasör kilidi (Ayarlar'dan proje başına kapatılır) kabuk komutlarında kesin değildir: bir betik veya derleme komutu hangi dosyalara yazacağını söylemezse beklemeden çalışır. "Tek seferlik" özel CLI'lar sıraya girmez.
- Aynı klasörde çalışan iki ajan aynı dosyayı kabuk komutuyla değiştirirse değişikliğin sahibi kesin belirlenemeyebilir. Kesin ayrım için ajanı worktree ile ekleyin.

Mimari: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
