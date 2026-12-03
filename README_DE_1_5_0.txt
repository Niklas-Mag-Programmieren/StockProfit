StockProfit 1.5.0 – erste Admin-/Support-Aktualisierung

Enthalten:
- Admin-Support direkt in der App. Nur die in script.js festgelegte Ersteller-UID sieht die Verwaltung.
- Supabase-RLS schützt zusätzlich: Nur diese UID kann alle Tickets lesen und Tickets beantworten/Status ändern.
- Passwort-Zurücksetzen: Nach dem E-Mail-Link erscheint ein Formular zum Festlegen des neuen Passworts.
- Service-Worker-Version auf 1.5.0 erhöht; vorhandene WebP-App-Icons werden im Cache geführt.

WICHTIG VOR DEM DEPLOYMENT:
1. Zuerst Backup der bestehenden Dateien und Supabase-Daten aufbewahren.
2. Die Dateien index.html, style.css, script.js und sw.js im GitHub-Projekt ersetzen.
3. SUPABASE_SUPPORT_ADMIN_1_5_0.sql einmal im Supabase SQL Editor ausführen.
   Das Skript ergänzt nur Policies und Berechtigungen der Tabelle support_requests.
   Die Tabelle user_data wird nicht geändert.
4. Danach Website neu laden und mit dem Ersteller-Konto anmelden.
5. Support-Verwaltung testen: mit einem zweiten Nutzer ein Testticket senden, dann als Ersteller antworten.

Hinweis:
- Dies ist eine gezielte 1.5.0-Teilausgabe für Admin-Support und Passwort-Reset. Weitere geplante Upgrades (QR-Codes, Gewinnziel, Prognose, Dashboard-Anpassung, Verkaufsdauer, weitere Statistiken und neues Logo) sind noch nicht in dieser ZIP enthalten.
- Die Integration wurde statisch geprüft, aber nicht mit deinem echten Supabase-Projekt live getestet.
