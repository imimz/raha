// Runs before app.js and in any WebView: one too old for app.js would otherwise show an empty page.
if (!Element.prototype.replaceChildren || !window.CSS || !CSS.supports('inset-inline-start', '0')) {
  document.getElementById('page').textContent = 'برای اجرای رها، «Android System WebView» یا «Google Chrome» را از گوگل‌پلی به‌روز کن و دوباره برنامه را باز کن. \n\nTo run Raha, update “Android System WebView” or “Google Chrome” from Google Play and open the app again.';
}
