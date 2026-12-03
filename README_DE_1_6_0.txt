StockProfit 1.6.0 – Gastmodus, QR-Codes und Reselling-Auswertungen

Enthaltene Erweiterungen:
- Startauswahl: anmelden/registrieren oder ohne Anmeldung fortfahren.
- Gastmodus mit 5 erstellbaren Listings; Dashboard, Einkäufe, Verkäufe, Ausgaben, Statistiken und Einstellungen bleiben nutzbar. Support nur mit Konto.
- Gastdaten werden lokal im Browser gespeichert. Beim späteren Login werden Gastdaten per ID zusammengeführt, ohne vorhandene Kontodaten zu überschreiben. Bei fehlgeschlagener Cloud-Übernahme bleiben Gastdaten lokal erhalten.
- QR-Code je Artikel; Scan öffnet den Artikel-Link. Für geräteübergreifenden Zugriff muss dasselbe Konto angemeldet sein.
- Artikel duplizieren, Detailansicht, mehrere Fotos bei Neuanlage, Notizen, Barcode und erwarteter Verkaufspreis.
- Gewinn-Prognose für offene Artikel, Monatsziel mit Fortschritt, anpassbare Dashboard-Karten.
- Verkaufsdauer, Statistikfilter, Gewinn nach Marke/Plattform, bester und schwächster Artikel.
- PDF-Druckfunktion (Browser-Druckdialog), Impressum-/Datenschutz-Platzhalter zur Ergänzung durch Betreiber.
- Passwort-Reset-Fehlermeldung verständlicher.

Deployment:
1. Vorhandene Dateien sichern.
2. index.html, script.js, style.css, sw.js und Assets aus diesem Paket in GitHub Pages hochladen.
3. Es ist kein neues SQL für die bestehenden Tabellen user_data und support_requests erforderlich.
4. Nach Deployment STRG+F5 drücken oder App-Cache aktualisieren.

Wichtige Hinweise:
- Gastdaten liegen ausschließlich im lokalen Browser. Browserdaten löschen oder Gerätewechsel vor der Anmeldung kann Gastdaten entfernen; vor größeren Eingaben Backup exportieren.
- QR-Codes enthalten einen Link auf den Artikel. Auf anderen Geräten ist eine Anmeldung in dasselbe Konto erforderlich.
- Die rechtlichen Angaben sind bewusst als Platzhalter gehalten und müssen vor öffentlicher Nutzung vollständig ergänzt und geprüft werden.
- Mehrere Fotos werden im bestehenden JSON-Datensatz gespeichert. Ein separater Supabase-Storage-Bucket wurde nicht automatisch angelegt, damit keine bestehende Datenbank-/Storage-Konfiguration verändert wird.
- Änderungen wurden statisch geprüft; Live-Tests gegen das Supabase-Projekt und den GitHub-Pages-Deployment sind noch erforderlich.
