# BUDGEit

A personal budgeting and expense tracker — plain HTML/CSS/JS, installed as a home-screen app on iPhone. All data stays on your device; there is no backend and no analytics. The only optional connection is Email Import, which talks to a script in your own Google account.

## Install on your iPhone

1. Open **https://harshtd21.github.io/BUDGEit/** in Safari.
2. Tap the Share icon → **Add to Home Screen**.
3. Launch the app from its new icon — it works fully offline once installed.

## Importing transactions from email (optional)

BUDGEit can read your bank's transaction alerts from Gmail, so you don't have to type them in.

1. In **Profile → Email Import**, add the addresses your bank sends alerts from.
2. Tap **Gmail Connection** and follow the steps to add a small script to your own Google account. It's easiest on a computer; a setup code then connects your phone.
3. New alerts are fetched when you open the app. Review them, then tap **Add**.
4. To bring in past spending, tap **Import older emails** under an address. It can read that address's full history, lets you set a category per merchant, and can be undone.

The script ([`google-script/Code.gs`](google-script/Code.gs)) has read-only Gmail access and returns only transaction alerts from the addresses you listed. Google can't limit access to particular senders, so the permission itself covers the whole mailbox. The app adds your private key when you copy the script: never commit that copy.

## Backing up your data

Since all data is local to your phone, use **Profile → Export Data (JSON)** periodically to save a backup file (e.g. to the Files app or via AirDrop/email to yourself). **Profile → Import Data (JSON)** restores from a backup, replacing all current data.

## Privacy and security

- Your data stays in your browser's storage on your device. This repository holds only the app's code.
- A content security policy in `index.html` lets the app run only its own code, and connect only to this site and Google's script service.
- Backup files are checked before they replace anything.

If you work on a copy of this repository, turn on the commit guard once. It blocks backups, statements, screenshots, keys and personal email addresses from being committed:

```
git config core.hooksPath .githooks
```
