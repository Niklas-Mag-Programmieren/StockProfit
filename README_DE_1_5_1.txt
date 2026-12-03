StockProfit 1.5.1 – Admin-Support und Passwort-Reset-Korrektur

Änderungen:
- Admin-Support zeigt Tickets als kompakte, einklappbare Zeilen. In der Übersicht sieht man Betreff, Kategorie, Datum und Status (Offen, In Bearbeitung oder Gelöst). Beim Aufklappen erscheinen Nachricht, Screenshot, Antwortfeld und Status-Auswahl.
- Passwort-Reset: zusätzliche Erkennung des Recovery-Typs in der URL, damit das Formular zum Setzen eines neuen Passworts auch dann angezeigt wird, wenn der Auth-Callback bereits vor Registrierung des Listeners verarbeitet wurde.
- Service-Worker-Cache auf 1.5.1 erhöht.

Deployment:
1. Backup der aktuellen Website-Dateien behalten.
2. Im GitHub-Repository index.html, script.js, style.css, sw.js und ggf. unveränderte App-Assets aus diesem Paket hochladen/ersetzen.
3. Supabase-SQL muss NICHT erneut ausgeführt werden. Die bestehende Admin-Support-Konfiguration bleibt bestehen.
4. Nach GitHub-Pages-Deployment mit STRG+F5 neu laden.
5. Passwort-Reset testen: zuerst abmelden, neuen Reset-Link anfordern, Link in derselben Browser-Instanz öffnen. Das Formular sollte das neue Passwort abfragen.
6. Admin-Support testen: Liste ist standardmäßig kompakt; Ticket-Zeile anklicken, um Details und Antwortformular aufzuklappen.

Hinweis: Der Passwort-Reset hängt auch von der Supabase Auth URL Configuration ab. Die Redirect-URL https://niklas-mag-programmieren.github.io/StockProfit/ muss in Supabase unter Authentication > URL Configuration als Redirect URL erlaubt sein. Die Änderung wurde lokal statisch geprüft, nicht live gegen das Supabase-Projekt getestet.
