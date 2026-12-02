# Invoices

A small iPhone web app for UK day-rate invoicing. Add it to your Home Screen from Safari and it works like an app, offline.

- Pick a client, tap the days you worked on a calendar, add expenses such as mileage, and the totals (and VAT, if you're registered) work themselves out. Each client can have a weekday and a weekend rate; half days are charged at half the rate, and days can carry a branch or place.
- Makes a one-page A4 PDF invoice on the phone and opens the share sheet, so you can send it from Mail or WhatsApp or save it to Files.
- UK style: pounds sterling, DD/MM/YYYY dates, sort code and account number, VAT registration number and VAT column, Companies House details in the footer, and optional late payment wording.
- Six invoice styles (Bilal, Classic, Modern, Minimal, Elegant, Boxed) that you can rename, chosen per client or per invoice, with your own colour and logo.
- Log each day as you work it: one tap adds it to that client's invoice for the month, ready to send at month end, and can log the journey too. Each client can keep its usual distance, and branch distances, so the miles fill themselves in.
- A diary of the days you're booked, with repeat bookings and a warning if a day is already taken. On the day, one tap logs it.
- A reminder at the start of the month when last month's invoices are ready to send.
- Sends each invoice with a covering email you can edit first. The wording for invoices, reminders, statements and credit notes is saved in Settings, and fill-ins such as [their name] and [total] complete themselves.
- Tracks drafts, sent, overdue and paid invoices. Overdue invoices get a polite payment reminder, sent with the invoice attached.
- Credit notes to cancel or reduce an invoice, with their own numbers, and statements of account for any client.
- A mileage log at HMRC's approved rates (45p a mile for the first 10,000 business miles in the tax year, then 25p), and expenses with a photo of the receipt.
- Starts next month's invoice for a client in one tap.
- A year summary of income, mileage and expenses (UK tax year, or a year starting in any month), and a year-end pack for your accountant: a summary, every invoice in one PDF, spreadsheets and the receipts, shared in one go.
- An optional lock: Face ID or a PIN.

## Privacy

Your details, bank account, clients and invoices are saved only on the device you use. Nothing is uploaded and there is no account. This site only serves the app itself.

## Install on an iPhone

1. Open the app's address in Safari.
2. Tap **Share** (on newer iPhones it's in the **•••** menu), then **Add to Home Screen**.
3. Open it from the Home Screen and fill in **Settings**.

Back up from Settings now and then: deleting the Home Screen icon also deletes its data.

## Developing

Run `python3 -m http.server 8123` in this folder and open http://localhost:8123. When you change the app, bump `VERSION` in `sw.js` so installed copies pick up the update.
