# Google Cloud setup

Support does this once, in about 15 minutes. Use the **Workspace** account throughout.

1. Open https://console.cloud.google.com.
2. Project picker → **New project** → name `ACU Intl Books`, organisation = the Workspace domain → **Create**.
3. **APIs & Services → Library**: enable **Google Drive API**, **Google Sheets API** and **Gmail API** (read for the receipts that come by email. Only labels are ever changed: processed emails move out of the Inbox and personal-card emails are marked read. Nothing is deleted or sent).
4. **Google Auth Platform → Branding**: app name `ACU Int'l Books`, support email = your address.
5. **Audience**: user type **Internal**. If Internal is greyed out, the project is not under the Workspace organisation or the account is not a Workspace account.
6. **Data access**: add the scopes `https://www.googleapis.com/auth/drive`, `https://www.googleapis.com/auth/spreadsheets` and `https://www.googleapis.com/auth/gmail.modify` (read plus label changes). Full `drive` is needed to find existing shared-drive folders; Internal apps need no verification for it or for the restricted Gmail scope. After adding a scope, run `npm run auth` again.
7. **Clients → Create client** → type **Desktop app** → name `acu-intl-books-cli` → **Create** → **Download JSON**. Save it as `.secrets/oauth-client.json` in this repo.
8. Run `npm run auth`. The browser opens; approve access. The token is saved to `.secrets/google-token.json`.
9. If you see "access blocked by admin" (Google means the Workspace administrator, not the program's admin): admin.google.com → Security → Access and data control → API controls → mark the app as **Trusted**.

## If Internal is not possible

Use **External** with publishing status **Testing**, and add yourself as a test user. This works, but the token expires every 7 days; rerun `npm run auth` when a command says the token was revoked or expired.
