<div dir="rtl">

# رها

کلاینت V2Ray، WireGuard و WARP برای ویندوز ۱۰ و ۱۱، بر پایه‌ی هسته‌های sing-box 1.14 و Xray 26.12. رایگان و متن‌باز.

**[دانلود آخرین نسخه](https://github.com/imimz/raha/releases/latest)**

![رها: فهرست سرورها و برنامه‌های معروف](shots/raha-1.8.1.png)

## چرا می‌شود به رها اعتماد کرد؟

لازم نیست حرف ما را قبول کنی؛ خودت چک کن.

- **همه‌ی کد رها همین‌جاست.** چیزی پنهان نیست و هر کسی می‌تواند آن را بخواند یا خودش بسازد.
- **فایل دانلودی را خود گیت‌هاب می‌سازد**، از روی همین کد و با [این دستورها](.github/workflows/build.yml). کنارش گواهی امضاشده‌ای هست که می‌گوید فایل از کدام نسخه‌ی کد ساخته شده.
- **هسته‌ها دستکاری نشده‌اند.** sing-box و Xray همان فایل‌های رسمی‌اند و موقع ساخت، کد SHA-256 آن‌ها چک می‌شود ([get-cores.js](scripts/get-cores.js)).
- **رها آمار جمع نمی‌کند** و سرور خودش، حساب کاربری یا تبلیغ ندارد.

### رها به کجا وصل می‌شود؟

| کجا | برای چه |
|---|---|
| سرورها و لینک‌های سابی که خودت اضافه کرده‌ای | کار اصلی برنامه |
| `gstatic.com` | پینگ و سالم بودن سرورها (قابل تغییر) |
| `cloudflare.com` | نشان دادن IP و کشور اتصال |
| `raw.githubusercontent.com` | فهرست سایت‌های ایرانی و تبلیغات |
| `api.github.com` و `github.com` | آپدیت هسته‌ها، وقتی خودت بزنی |
| `cloudflareclient.com` | ساخت حساب WARP، وقتی خودت بزنی |
| سرور DNSی که انتخاب کرده‌ای | پیدا کردن آدرس سایت‌ها |

### چیزهایی که باید بدانی

- سرورهایت فقط روی کامپیوتر خودت، در `%APPDATA%\raha`، ذخیره می‌شوند و رمزگذاری نشده‌اند. فایل پشتیبان را به کسی نده.
- رها سرور نمی‌فروشد و نمی‌دهد. صاحب سروری که وصل می‌شوی می‌تواند ببیند به چه سایت‌هایی می‌روی؛ به سرور هم باید اعتماد داشته باشی.
- فایل نصب امضای پولی ویندوز ندارد، پس SmartScreen ممکن است هشدار بدهد.

### چک کردن فایل دانلودی

با [GitHub CLI](https://cli.github.com):

</div>

```powershell
gh attestation verify .\Raha-Setup-1.9.0.exe --repo imimz/raha
```

<div dir="rtl">

یا خروجی `Get-FileHash` را با فایل `SHA256SUMS.txt` کنار همان نسخه مقایسه کن.

## شروع

1. برنامه را باز کن و در «سرورها» لینک ساب یا کانفیگت را بچسبان.
2. یک سرور انتخاب کن (یا «خودکار») و در «خانه» دکمه‌ی اتصال را بزن.

### فقط استیم از VPN، بقیه با IP خودت

1. در «تونل برنامه‌ها» گزینه‌ی **فقط برنامه‌های انتخابی** را بزن.
2. در ستون سبز «افزودن برنامه» را بزن و Steam را اضافه کن. بازی‌هایش، حتی روی درایوهای دیگر، خودکار حساب می‌شوند.
3. دکمه‌ی پایین صفحه را بزن تا VPN با روش **تونل** وصل شود. ویندوز یک بار اجازه‌ی مدیر می‌خواهد.
4. برنامه‌ای که از قبل باز بوده را یک بار ببند و باز کن.

علامت **!** کنار عنوان هر صفحه توضیح ساده‌ی همان بخش را نشان می‌دهد.

در «اتصال‌ها» می‌بینی هر برنامه از کدام مسیر می‌رود.

### کلش و بازی‌های گوگل پلی از VPN

در «تونل برنامه‌ها» کنار «بازی‌های گوگل پلی» دکمه‌ی «از VPN برود» را بزن. بازی داخل شبیه‌ساز (`crosvm.exe`) اجرا می‌شود، نه در خود پنجره‌ی Google Play Games؛ برای همین رها کل پوشه‌ی برنامه را انتخاب می‌کند. بازی اگر باز بود، یک بار ببند و باز کن.

### یک سایت از سرور، بدون وصل کردن VPN

در «سایت‌ها» نام سایت (مثلاً `instagram.com`) را با «از سرور» اضافه کن. تا رها باز و بخش «پروکسی» روشن است، مرورگر همان سایت را از سرور باز می‌کند و بقیه‌ی سایت‌ها دست نمی‌خورند.

- رها برای این کار «اسکریپت خودکار پروکسی» ویندوز را پر می‌کند و موقع خروج پاکش می‌کند.
- اگر برنامه‌ی دیگری پروکسی ویندوز را گرفته باشد، رها کنار می‌ایستد و وقتی آزاد شد برمی‌گردد.
- برنامه‌هایی که تنظیم پروکسی ویندوز را نمی‌خوانند با این روش نمی‌روند؛ برای آن‌ها «تونل برنامه‌ها» را استفاده کن.

### دیسکورد، اسپاتیفای و برنامه‌های معروف، بدون VPN

در «پروکسی» زیر «برنامه‌های معروف» برنامه را روشن کن، بعد کامل ببندش و دوباره بازش کن. تماس صوتی و بازی از پروکسی رد نمی‌شوند و «تونل برنامه‌ها» می‌خواهند. تا Discord روشن است رها پروکسی ساده‌ی ویندوز را هم پر می‌کند، چون آپدیت‌کننده‌ی Discord فقط همان را می‌شناسد.

### پروکسی، جدا از VPN

تا رها باز است (حتی کنار ساعت و وقتی VPN قطع است)، روی `127.0.0.1:2080` یک پروکسی HTTP و SOCKS5 کار می‌کند. این بخش کانفیگ‌های خودش را دارد: فقط آن‌هایی که در صفحه‌ی «پروکسی» می‌گذاری استفاده می‌شوند. هسته‌اش هم جداست، پس عوض کردن سرور VPN قطعش نمی‌کند. فقط با روشن یا خاموش شدن حالت «تونل» یا «فقط DNS» اتصال‌هایش یک بار از نو باز می‌شوند، چون مسیر شبکه‌ی کل ویندوز عوض می‌شود.

روش انتخاب سرور (بدون قطع شدن قابل تغییر است):

| روش | چه می‌کند |
|---|---|
| کمترین پینگ | سریع‌ترین سرور؛ فقط اگر دیگری واضحاً بهتر باشد عوض می‌شود |
| کمترین بار | اتصال تازه به سروری می‌رود که رها کمتر از بقیه رویش اتصال و ترافیک دارد. شلوغی سرور از طرف کاربران دیگر از بیرون دیده نمی‌شود |
| پایدارترین | کمترین نوسان پینگ و بی‌جوابی |
| پخش مساوی | نوبتی بین همه‌ی سرورهای سالم |
| یک سرور ثابت | انتخاب خودت؛ وقتی بیفتد موقتاً یکی دیگر |

در همه‌ی روش‌ها سروری که جواب ندهد کنار می‌رود و وقتی برگشت دوباره استفاده می‌شود. فهرست «تونل برنامه‌ها» روی پروکسی اثر ندارد؛ سایت‌های ایرانی و قانون‌های صفحه‌ی «سایت‌ها» اثر دارند.

با «اشتراک با دستگاه‌های دیگر شبکه»، گوشی یا کنسول هم با IP این کامپیوتر، همان پورت، نام کاربری `raha` و رمزی که برنامه می‌سازد وصل می‌شود. از بیرون شبکه‌ی خانگی کسی نمی‌تواند وصل شود.

## پشتیبانی

| | |
|---|---|
| پروتکل‌ها | VLESS (با Reality و Vision)، VMess، Trojan، Shadowsocks، Hysteria 1 و 2، TUIC، AnyTLS، WireGuard، NaiveProxy، SOCKS |
| ترابردها | TCP، WebSocket، gRPC، HTTP/2، HTTPUpgrade، QUIC، XHTTP، mKCP |
| فقط با Xray | XHTTP، mKCP و رمزنگاری VLESS؛ برنامه خودش هسته‌ی درست را انتخاب می‌کند |
| ورودی | لینک، ساب (متنی، base64 و JSON مدل sing-box)، فایل ‎.conf وایرگارد |
| پشتیبانی نمی‌شود | AmneziaWG، ساب مدل Clash، و VLESS/Trojan بدون رمزنگاری روی XHTTP یا mKCP (Xray نمی‌پذیرد) |

## برای توسعه

</div>

```powershell
npm ci
npx install-electron
node scripts/get-cores.js   # official sing-box and Xray files, checksum-verified
npm start          # run from source
npm test           # unit + end-to-end tests against local sing-box and Xray servers
npm run dist       # installer and portable exe in dist/
```

The project path must be short (Windows' 260-character limit) for `npm run dist`.

| Path | What it does |
|---|---|
| `src/lib/parser.js` | share links, subscriptions, WireGuard files → servers |
| `src/lib/config.js` | settings + servers → sing-box configuration |
| `src/lib/xray.js` | servers only Xray can speak to; Xray runs beside sing-box as a local SOCKS outbound |
| `src/lib/engine.js` | connect, reconnect, crash recovery, latency tests |
| `src/lib/wg.js`, `warp.js` | WireGuard handshake probe, WARP registration and endpoint scan |
| `src/lib/sysproxy.js` | Windows proxy, with restore of the previous value |
| `src/lib/sites.js` | the user's site rules, and the proxy script for browsers |
| `src/lib/updates.js` | rule files and checksum-verified core updates |
| `src/main.js`, `src/ui/` | Electron shell and interface |
| `scripts/smoke.js` | drives the real app and takes screenshots |
| `scripts/get-cores.js` | downloads the two cores into `resources/core` |
| `.github/workflows/build.yml` | tests, builds and publishes on GitHub |

Raha is free software under the [GNU GPL v3](LICENSE).

sing-box is licensed under GPLv3 (unmodified, https://github.com/SagerNet/sing-box) and Xray-core (unmodified, https://github.com/XTLS/Xray-core) under MPL-2.0; both licences ship next to the binaries in `resources/core`.

## ظاهر و پینگ

- فونت برنامه [وزیرمتن](https://github.com/rastikerdar/vazirmatn) است (مجوز OFL، کنار فایل فونت در `src/ui/fonts`) و داخل خود برنامه است؛ چیزی از اینترنت نمی‌گیرد.
- حالت روشن و تیره با دکمه‌ی خورشید و ماه پایین منو عوض می‌شود. «مثل ویندوز» در صفحه‌ی تنظیمات است.
- پینگ زمان یک درخواست و جوابش از داخل سرور و روی اتصال باز است. هندشیک‌های اول کار حساب نمی‌شوند، چون عدد را دو تا چهار برابر نشان می‌دهند.
- پرچم‌ها از فونت [Twemoji Country Flags](https://github.com/talkjs/country-flag-emoji-polyfill) هستند (طرح پرچم‌ها از [Twemoji](https://github.com/twitter/twemoji)، مجوز [CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
- لوگوی برنامه‌ها از [Super Tiny Icons](https://github.com/edent/SuperTinyIcons) و [Lobe Icons](https://github.com/lobehub/lobe-icons) است (هر دو MIT؛ متن مجوزها در `src/ui/logos`). خود لوگوها نشان تجاری صاحبانشان هستند.
