# PayChase

PayChase is a React 19 and Vite business-management application for customer records,
invoices, payments, expenses, reports, and subscription management.

## Customer data and access

Application records are stored beneath `customers/{uid}`, using the authenticated Firebase
UID:

- `invoices`, `clients`, `payments`, and `expenses` are separate subcollections.
- `settings/preferences` and `settings/businessProfile` are separate documents.
- `subscriptions/current` contains a customer-selected plan and server-managed entitlement
  and payment fields.
- `billingPayments` stores private server-side subscription billing records. The browser
  cannot read this collection or `paymentAttempts`/`billingPrivate`; the authenticated
  `/api/billing-history` endpoint returns only a limited allowlist of customer-facing fields.
- `metadata/localStorageImportV1` tracks completion of an explicitly approved import.

The client requires a verified email before dashboard access. Firestore rules in this
repository are local source and are not deployed automatically. Review and test them against
the target Firebase project before production. Server Admin SDK routes bypass Firestore
client rules, so their token validation, UID scoping, and least-privilege credentials remain
separate security requirements.

Legacy localStorage data is retained. A verified customer must explicitly choose **Import
browser data**. Imports keep matching cloud document IDs and can be retried; subscription
activation and payment status are never imported or client-written.

## Financial reporting

Dashboard and report totals use shared calculations in `shared/financials.js`:

- **Money received** is the net of recorded customer payment entries, not the face value of
  invoices marked Paid and not PayChase subscription billing.
- Failed, pending, cancelled, and void payment entries are excluded. Entries with repeated
  provider references are counted once.
- Explicit refunds and chargebacks are deducted on their refund date. Ambiguous refund
  records, unknown statuses, invalid amounts, unsupported currencies, and incomplete data
  make affected totals unavailable rather than guessed.
- Outstanding invoice balances subtract linked recorded payments; invoice status Paid
  settles the invoice unless a linked refund is recorded.
- Monthly reporting uses UTC calendar-month boundaries and the account currency. The
  application does not convert currencies.

These are totals of customer-entered records, not independent bank or payment-provider
verification. Billing records for PayChase subscriptions are separate from customer
business-income metrics.

## PayChase AI

The optional assistant is server-side, read-only, gated by verified authentication, an
active server-verified subscription, customer consent, owner configuration, and durable
per-customer request limits. It is not enabled by repository defaults. The provider receives
precomputed aggregate financial summaries rather than raw invoice/payment/expense rows.
Financial source reads are capped at 2,000 records per collection; if a cap or data-quality
issue prevents a complete metric, the affected metric is withheld. The assistant does not
verify that manually entered receipts reached a bank account.

See [PAYCHASE-AI-OPERATIONS.md](./PAYCHASE-AI-OPERATIONS.md) for the current boundaries,
required server environment variable names, privacy gates, and owner decisions.

## Billing backend configuration

The Vercel Node.js API routes handle checkout initialization, callback verification,
Paystack webhooks, and recurring cancellation. The browser does not receive Paystack secret
keys or Firebase Admin credentials.

Server-only environment variable names:

- `PAYSTACK_MODE` — keep set to `test` until a separately reviewed launch.
- `PAYSTACK_SECRET_KEY` — secret matching the selected Paystack mode.
- `PAYSTACK_MONTHLY_PLAN` and `PAYSTACK_YEARLY_PLAN` — test plan identifiers.
- `PAYSTACK_CALLBACK_URL` — HTTPS callback URL.
- `FIREBASE_SERVICE_ACCOUNT_JSON` — server-side Firebase Admin credentials.

The local source does not configure external dashboards or deploy security rules. Do not
commit or print environment variable values.

The browser Firebase application configuration uses these `VITE_` variable names (the web
API key is public Firebase application configuration, not an Admin credential):

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`

PayChase AI server configuration names are documented in
[PAYCHASE-AI-OPERATIONS.md](./PAYCHASE-AI-OPERATIONS.md); the OpenAI key must remain server
only.

## Appearance

The dashboard offers Light and Dark appearance settings. The selected theme is stored in
customer preferences and a browser-local fallback is used for the sign-in flow. The UI uses
original CSS gradients and textures rather than remote background images, and honors
reduced-motion preferences.

## Local development and verification

Install dependencies with `npm install`, then run:

```text
npm run dev
npm test
npm run lint
npm run build
npm run test:firebase
```

Tests use synthetic data and mocked provider interfaces. They must not create real customer
accounts, contact Paystack/OpenAI, or mutate production records.

### Firestore Emulator security tests

The local-only `firebase.json` pins Firestore to `127.0.0.1:8080`, loads the repository's
`firestore.rules`, disables the Emulator UI, and uses the demo-only project ID
`demo-paychase-local`. The emulator tests require Java 21 or later. They never deploy rules.
The local runner downloads the pinned Firestore Emulator JAR only when needed and verifies
its expected size and SHA-256 before launching it; Firebase CLI is not a project dependency.

Run the rules and billing-history integration tests in a managed emulator lifecycle:

```text
npm run test:firebase
```

The local runner starts the Firestore Emulator, runs
`tests/emulator/firestore-security.emulator.js`, then stops the emulator. To start it
manually, run `npm run emulators:start` and stop it with Ctrl+C. The managed test command
sets `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` and `GCLOUD_PROJECT=demo-paychase-local`
for the test process.

The tests refuse to run unless both the expected loopback emulator host and demo project ID
are present. They seed only synthetic customer data. They cover owner reads/writes,
cross-customer denial, subscription-field restrictions, denial of direct client access to
private billing collections, Admin SDK access against the emulator, and the authenticated
billing-history projection using a synthetic token verifier. The verifier is a local test
double; the production Firebase ID-token verifier is separately covered by mocked unit
tests. The latest local emulator run passed all 6 tests (0 failed). Neither suite proves
production configuration or deployed rules.

### Safe authenticated-dashboard browser fixture

The browser fixture under `tests/browser/` uses a synthetic verified identity, synthetic
customer records, a local-only settings persistence adapter, a stub assistant, and a
mocked billing-history response. It does not initialize Firebase or send requests to
external services. To run it locally:

```text
node_modules\.bin\vite.cmd --config tests/browser/vite.config.js
```

Open `http://127.0.0.1:4174/tests/browser/dashboard.html`. This fixture tests dashboard UI
behavior and responsive layout, not Firebase Authentication, Firestore persistence, or
Firestore security-rule enforcement. The test-specific Vite config aliases the app's auth,
customer-data, and assistant modules; do not use it as an application server.

## Production readiness still requires

- Complete the explicit Firebase and billing verification checklist in
  [PAYCHASE-AI-OPERATIONS.md](./PAYCHASE-AI-OPERATIONS.md), including emulator rule tests
  and post-deployment confirmation in the intended project. Deploy only through the
  separately approved production process.
- Verify hosting secrets, Paystack test configuration, webhook URL, Firebase Admin
  permissions, and callback origins in the external service dashboards.
- Complete owner decisions and professional review for policy content, AI disclosures,
  provider data handling, retention, data location, and any international transfers.
- Keep Paystack and PayChase AI disabled for production until those checks and approvals are
  complete.
- Design and implement complete customer export, account closure/deletion, and retention
  processes before claiming those capabilities are available.
