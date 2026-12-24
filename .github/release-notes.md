<div dir="rtl">

## دانلود

- **Raha-Setup** نصب معمولی است. برای بیشتر آدم‌ها همین خوب است.
- **Raha-Portable** بدون نصب اجرا می‌شود.

ویندوز ۱۰ و ۱۱، نسخه‌ی ۶۴ بیتی.

ممکن است ویندوز هنگام باز کردن فایل پیام آبی SmartScreen نشان بدهد، چون رها گواهی امضای پولی ندارد. قبل از ادامه می‌توانی مطمئن شوی فایل دست‌نخورده است.

## از کجا بدانم فایل واقعی است؟

این فایل‌ها را خود گیت‌هاب از روی کد همین مخزن ساخته است. با [GitHub CLI](https://cli.github.com) می‌توانی چکش کنی:

</div>

```powershell
gh attestation verify .\Raha-Setup-1.9.0.exe --repo imimz/raha
```

<div dir="rtl">

یا کد SHA-256 فایل را با `SHA256SUMS.txt` مقایسه کن:

</div>

```powershell
Get-FileHash .\Raha-Setup-1.9.0.exe
```
