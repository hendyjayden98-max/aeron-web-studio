# PayChase AI — operator and privacy readiness

## Current state

The assistant is implemented as an optional, server-side feature. It is unavailable unless
the owner explicitly enables it, confirms the privacy readiness gate, supplies server-only
OpenAI configuration, and the customer separately gives unbundled consent. The repository
does not set these environment variables. Do not enable the feature until the owner decisions
below have been completed.

The UI remains visible to customers with active subscriptions, but it does not send messages
while the service is unavailable. The application does not persist chat transcripts. Each
successful request uses the OpenAI Responses API with `store: false`; this setting is not a
promise about provider retention, processing location, or other provider-side handling.

## Server-only configuration

Configure these only in the trusted server runtime. Never prefix them with `VITE_`, expose
them to browser code, add their values to source control, or print secret values:

- `PAYCHASE_AI_ENABLED`
- `PAYCHASE_AI_PRIVACY_APPROVED`
- `OPENAI_API_KEY`
- `OPENAI_MODEL`

The two owner-controlled gates are false by default and must not be enabled until all
readiness checks and approvals are complete. Verify applicable OpenAI data-use terms,
retention controls, processing locations and international-transfer arrangements, and
review the customer-facing disclosure and privacy policy first. Store the API key only in the
hosting provider's server-side secret manager and use a server-approved model identifier.

The application does not read `.env` to decide readiness for this guide, and this document
does not contain actual environment values. Enabling configuration is an external operator
action and is not performed by this code change.

## Identity, authorization, and data boundaries

- Every endpoint verifies a Firebase ID token with revocation checking and requires a
  verified email address.
- The server derives the customer UID only from that verified token. Request bodies cannot
  select a UID or data source.
- The server checks the customer's server-recorded Paystack-verified active entitlement
  before exposing assistant status or processing messages.
- Consent is stored by the server at
  `customers/{uid}/aiControls/consent`. Client Firestore reads and writes to `aiControls`
  are denied by the local rules.
- Durable per-UID rate counters are stored at
  `customers/{uid}/aiControls/rateLimit` and updated transactionally. Current limits are six
  requests per minute and sixty per UTC day.
- The assistant has no write tools and must not initiate payments, refunds, cancellations,
  subscription changes, or customer-record edits.
- Financial questions load UID-scoped invoices, payments, expenses, and the customer's
  selected currency. Server code computes the summary in `shared/financials.js`; the model
  receives the aggregate summary, completeness flags, warnings, and at most ten ordinal
  invoice-attention entries. A validated display invoice number is included only for those
  attention entries so the customer can identify them; Firestore document IDs are never
  included. The model does not receive raw customer transaction rows, client names, payment
  references, free-text descriptions, or provider credentials.
- Financial reads are capped at 2,000 records in each of `invoices`, `payments`, and
  `expenses`. If a collection exceeds the cap, totals dependent on that collection are
  unavailable rather than partial totals labelled complete.
- Financial summaries currently support:
  - Current and previous UTC calendar-month net recorded receipts, expenses, and net cash flow.
  - All-time net recorded receipts, recorded expenses, and paid invoice face value.
  - Paid/unpaid invoice counts, outstanding balance after linked payments, overdue amounts,
    distinct customers with balances, and up to ten invoices due or overdue within seven days.
  - Six-month monthly trends only when at least three months contain complete recorded
    activity and payment/expense dates are valid.
- Recorded customer receipts are customer-entered records, not bank-verified funds. PayChase
  subscription billing records are not included in customer income. Failed, pending,
  cancelled, and void payment states are excluded; duplicate external transaction references
  are counted once. Explicit refund/chargeback entries are deducted on their refund date.
  A `refunded` or `partially_refunded` record needs a separate positive `refundAmount` and
  valid `refundDate` in its document; records without those details make affected figures
  unavailable. Unknown statuses, invalid amounts, unsupported currency differences, and
  incomplete date data also fail closed.
- The account currency is read from `settings/preferences`. No currency conversion is
  performed. A missing or unsupported account currency makes financial summaries unavailable.
- Invoice-attention output contains validated display invoice numbers where present, along
  with balances, due dates, and derived statuses. If a number is missing or unsafe, the model
  receives `null` and must not invent an identifier.
- For clients, only aggregate counts are provided. Customer names and contact details,
  payment attempts, private billing data, subscription payment history, and credentials are
  excluded. The server may inspect a client label solely to calculate a distinct
  outstanding-customer count; it is not included in the model context. Current subscription
  status may be supplied for subscription questions, but not payment-provider references.
- The browser holds the visible conversation in component memory only. The server does not
  write conversation messages to Firestore or application logs.
- The local Firestore rules have not been deployed or verified against the production
  Firebase project. Firebase Admin accesses Firestore outside client rules, so API
  authorization and the server credential's least-privilege scope remain important.

## Required pre-production Firebase and billing verification

This is a checklist for the owner/operator; none of these production checks were performed
by the local test suite or this document update.

### Local emulator setup and test results

- `firebase.json` configures only the Firestore Emulator on `127.0.0.1:8080`, points it at
  the repository's `firestore.rules`, disables the Emulator UI, and uses the demo-only
  project `demo-paychase-local`. No `.firebaserc` production alias is configured.
- Java 21 or later is required by the Firebase Emulator. The local runner downloads the
  pinned Firestore Emulator 1.22.0 JAR from the official Firebase Storage URL if it is
  missing or fails integrity validation, then verifies its exact size and SHA-256 before
  launch. It does not require
  Firebase CLI. `npm run test:firebase` starts the emulator, runs
  `tests/emulator/firestore-security.emulator.js`, and stops the emulator afterward. For
  manual use, `npm run emulators:start` runs it in the foreground; stop it with Ctrl+C. A
  separate test process requires
  `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` and
  `GCLOUD_PROJECT=demo-paychase-local`.
- Emulator tests abort if the loopback host or exact demo project ID is missing, preventing
  an accidental connection to a configured production project. Test records and identities
  are synthetic.
- The Firestore security suite verifies owner access, cross-UID read/write denial, allowed
  own-record access with a verified active entitlement, protected subscription payment
  fields, direct client denial for `billingPayments`, `paymentAttempts`, and `billingPrivate`,
  and privileged Admin access using only the local emulator. It also exercises the actual
  billing-history handler against emulator-backed records and checks its allowlisted
  response. The endpoint test uses the real `requireVerifiedUser` logic with an injected
  synthetic token verifier; it does not mint or validate a production Firebase token.
- The mock provider fields in the billing documents are synthetic. No Paystack API is
  contacted. The latest local emulator run passed all 6 tests (0 failed). Passing local
  tests must not be described as proof of production security. After removing the Firebase
  CLI development dependency, `npm audit` reported zero dependency advisories.

1. Confirm the intended Firebase project is the same one used by the browser configuration,
   Firebase Admin runtime, hosting environment, and approved Firestore rules. Never copy
   service credentials into browser configuration or source control.
2. Test the exact local `firestore.rules` against the Firebase Emulator Suite before
   deployment. Cover:
   - a verified customer with an active, unexpired, server-verified entitlement accessing
     only that customer's invoices, clients, payments, expenses, and settings;
   - a different UID, an unverified email, and a missing, inactive, expired, or unverified
     subscription being denied access to premium customer data;
   - customers being able to select only an allowed `selectedPlan`, not to change status,
     payment status, verification source, or expiry;
   - browser reads and writes to `billingPayments`, `paymentAttempts`, `billingPrivate`,
     and `aiControls` being denied, and unlisted paths remaining denied.
3. Before any separately approved rule deployment, compare the proposed deployed rules with
   the reviewed local file. After deployment, verify the deployed rules in the intended
   Firebase project; the local file alone does not establish production protection.
4. Remember Firebase Admin bypasses Firestore client rules. Verify each deployed server
   endpoint independently checks a Firebase ID token, derives UID only from that token,
   uses only that UID's records, and has an appropriately restricted server identity.
5. Verify the deployed billing-history route accepts GET only, requires verified
   authentication, reads only `customers/{authenticatedUid}/billingPayments`, caps the
   query, and returns only its documented plan/amount/currency/status/date allowlist.
   Confirm actual Firestore IDs, Paystack references, provider metadata, and credentials
   are absent from responses and browser bundles. Exercise unauthenticated and cross-UID
   requests in a non-production environment.
6. Confirm hosting configuration and server logs do not expose credentials or private
   provider data. No production configuration, deployed rule, or customer record was
   inspected or changed for this checklist.

## Account data lifecycle: current status and required decisions

- The Settings page offers a customer-triggered JSON backup of selected dashboard data and
  the safe billing-history projection. It is not implemented or verified as a complete
  privacy-access export across Firebase Auth, Firestore server-only records, provider
  systems, logs, or backups.
- No self-service account deletion or account-closure workflow was found. There is no
  implemented process that coordinates sign-in revocation, recurring billing cancellation,
  recursive deletion of customer subcollections, server-only billing/AI-control data,
  backups, or provider-held data.
- No owner-approved retention schedule or automatic record-expiry process was found.
  Consent and rate-limit records have no implemented general expiry workflow.
- Before making export, closure, deletion, or retention promises, the business owner must
  identify data categories and approve the applicable procedures and periods with
  professional advice. Technical implementation must then cover authenticated export,
  closure/cancellation coordination, deletion exceptions, backups and third-party records,
  with retry-safe processing and an auditable completion result that does not log sensitive
  customer data. No retention period or deletion promise is established here.

## Customer disclosure and consent

Consent is unchecked by default and recorded server-side with the disclosure version and a
server timestamp. Customers can withdraw consent; withdrawal clears the current in-memory
conversation. Previous consent records are not automatically deleted.

Before enabling, the owner must decide and document the actual:

- provider and purposes for AI processing;
- information about provider retention, opt-out or training settings, and sub-processors;
- locations where processing/storage may occur and any applicable transfer safeguards;
- retention and deletion handling for consent/rate-limit records and provider-held data;
- legal basis, privacy-notice language, customer rights/contact route, and any required
  assessment or professional advice.

These are not established by the code. The policy pages remain drafts, and this integration
does not establish legal compliance or satisfy any external legal review. Do not treat
`PAYCHASE_AI_PRIVACY_APPROVED=true` as a substitute for doing and recording the review.

## Local verification

Use `npm test`, `npm run lint`, and `npm run build`. The assistant tests use synthetic data
and mocked Firestore/OpenAI interfaces; they must not call OpenAI, Paystack, or real customer
accounts. A production-like Firebase emulator/authentication test and provider-configuration
verification remain separate tasks.

The shared calculations are covered by `tests/financials.test.js`, including linked partial
payments, recorded versus invoice amounts, failed and duplicate payments, explicit and
ambiguous refunds, currency mismatch, collection truncation, invalid dates, and UTC month
boundaries. These tests establish deterministic local behavior only; they do not prove that
existing customer records are accurate or independently verified.
