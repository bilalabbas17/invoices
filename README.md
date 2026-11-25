# Invoices

A small iPhone web app for UK day-rate invoicing. Add it to your Home Screen from Safari and it works like an app, offline.

- Pick a client, tap the days you worked on a calendar, add expenses such as mileage, and the totals (and VAT, if you're registered) work themselves out.
- Makes a one-page A4 PDF invoice on the phone and opens the share sheet, so you can send it from Mail or WhatsApp or save it to Files.
- UK style: pounds sterling, DD/MM/YYYY dates, sort code and account number, VAT registration number and VAT column, Companies House details in the footer, and optional late payment wording.
- Three invoice styles (Classic, Modern, Minimal), with your own colour and logo.
- Tracks drafts, sent, overdue and paid invoices, with a running total for the UK tax year.

## Privacy

Your details, bank account, clients and invoices are saved only on the device you use. Nothing is uploaded and there is no account. This site only serves the app itself.

## Install on an iPhone

1. Open the app's address in Safari.
2. Tap **Share** (on newer iPhones it's in the **•••** menu), then **Add to Home Screen**.
3. Open it from the Home Screen and fill in **Settings**.

Back up from Settings now and then: deleting the Home Screen icon also deletes its data.

## Developing

Run `python3 -m http.server 8123` in this folder and open http://localhost:8123. When you change the app, bump `VERSION` in `sw.js` so installed copies pick up the update.
