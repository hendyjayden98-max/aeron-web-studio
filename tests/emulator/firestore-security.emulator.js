import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  deleteApp,
  initializeApp as initializeAdminApp,
} from 'firebase-admin/app';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import {
  doc,
  getDoc,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { createBillingHistoryHandler } from '../../server/billing-history.js';
import { requireVerifiedUser } from '../../server/firebase-admin.js';

const PROJECT_ID = 'demo-paychase-local';
const CUSTOMER_A = 'synthetic-customer-a';
const CUSTOMER_B = 'synthetic-customer-b';
const FUTURE_EXPIRY = Timestamp.fromDate(new Date('2099-01-01T00:00:00.000Z'));
const TEST_DIR = fileURLToPath(new URL('../..', import.meta.url));

let environment;
let adminApp;
let adminDb;

function customerDoc(uid, path) {
  return `customers/${uid}/${path}`;
}

async function seedCustomerData() {
  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    for (const [uid, number] of [[CUSTOMER_A, 'A'], [CUSTOMER_B, 'B']]) {
      await setDoc(doc(db, customerDoc(uid, 'subscriptions/current')), {
        plan: 'monthly',
        selectedPlan: 'monthly',
        status: 'active',
        paymentStatus: 'paid',
        verificationSource: 'paystack_verified',
        expiresAt: FUTURE_EXPIRY,
      });
      await setDoc(doc(db, customerDoc(uid, `invoices/invoice-${number}`)), {
        number: `TEST-${number}-001`,
        amount: 125,
        status: 'Pending',
      });
      await setDoc(doc(db, customerDoc(uid, 'settings/preferences')), {
        currency: 'ZAR',
      });
      await setDoc(doc(db, customerDoc(uid, 'settings/businessProfile')), {
        businessName: `Synthetic customer ${number}`,
      });
      await setDoc(doc(db, customerDoc(uid, 'billingPayments/private-record')), {
        amount: 29900,
        currency: 'ZAR',
        status: 'paid',
        plan: 'monthly',
        createdAt: Timestamp.fromDate(new Date('2026-12-01T00:00:00.000Z')),
        reference: `private-provider-reference-${number}`,
        transactionId: `private-transaction-${number}`,
        providerMetadata: { customerCode: `private-customer-code-${number}` },
        internalDocumentMarker: `private-document-id-${number}`,
      });
      await setDoc(doc(db, customerDoc(uid, 'paymentAttempts/private-attempt')), {
        reference: `private-attempt-reference-${number}`,
      });
      await setDoc(doc(db, customerDoc(uid, 'billingPrivate/provider-data')), {
        providerCustomerCode: `private-provider-code-${number}`,
      });
    }
  });
}

function makeResponse() {
  return {
    statusCode: null,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
    json(value) {
      this.body = value;
      return this;
    },
  };
}

function makeBillingHandler() {
  const claims = new Map([
    ['synthetic-token-a', {
      uid: CUSTOMER_A,
      email: 'customer-a@example.invalid',
      email_verified: true,
    }],
    ['synthetic-token-b', {
      uid: CUSTOMER_B,
      email: 'customer-b@example.invalid',
      email_verified: true,
    }],
  ]);
  const auth = {
    async verifyIdToken(token, checkRevoked) {
      assert.equal(checkRevoked, true);
      const decoded = claims.get(token);
      if (!decoded) throw new Error('Unknown synthetic test token.');
      return decoded;
    },
  };
  return createBillingHistoryHandler({
    getAdmin: () => ({ db: adminDb }),
    verifyUser: (request) => requireVerifiedUser(request, { auth }),
  });
}

before(async () => {
  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || '';
  assert.match(
    emulatorHost,
    /^(127\.0\.0\.1|localhost):8080$/,
    'Refusing to run unless connected to the configured local Firestore emulator.'
  );
  assert.equal(
    process.env.GCLOUD_PROJECT,
    PROJECT_ID,
    'Refusing to run unless Firebase CLI selected the demo-only project.'
  );

  const rules = await readFile(resolve(TEST_DIR, 'firestore.rules'), 'utf8');
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { host: '127.0.0.1', port: 8080, rules },
  });
  adminApp = initializeAdminApp({ projectId: PROJECT_ID }, `paychase-emulator-${process.pid}`);
  adminDb = getAdminFirestore(adminApp);
});

beforeEach(async () => {
  await environment.clearFirestore();
  await seedCustomerData();
});

after(async () => {
  if (environment) await environment.cleanup();
  if (adminApp) await deleteApp(adminApp);
});

test('verified active customers can access and modify only their own business data', async () => {
  const customerA = environment.authenticatedContext(
    CUSTOMER_A,
    { email_verified: true }
  ).firestore();
  const ownInvoice = doc(customerA, customerDoc(CUSTOMER_A, 'invoices/invoice-A'));

  await assertSucceeds(getDoc(ownInvoice));
  await assertSucceeds(setDoc(
    doc(customerA, customerDoc(CUSTOMER_A, 'invoices/new-invoice')),
    { number: 'TEST-A-002', amount: 50, status: 'Pending' }
  ));
  await assertSucceeds(updateDoc(
    doc(customerA, customerDoc(CUSTOMER_A, 'subscriptions/current')),
    { selectedPlan: 'yearly' }
  ));
  await assertFails(updateDoc(
    doc(customerA, customerDoc(CUSTOMER_A, 'subscriptions/current')),
    { paymentStatus: 'failed' }
  ));
});

test('unverified and expired customers cannot read protected business data', async () => {
  const invoicePath = customerDoc(CUSTOMER_A, 'invoices/invoice-A');
  const unverified = environment.authenticatedContext(
    CUSTOMER_A,
    { email_verified: false }
  ).firestore();
  await assertFails(getDoc(doc(unverified, invoicePath)));

  await environment.withSecurityRulesDisabled(async (context) => {
    await updateDoc(
      doc(context.firestore(), customerDoc(CUSTOMER_A, 'subscriptions/current')),
      { expiresAt: Timestamp.fromDate(new Date('2000-01-01T00:00:00.000Z')) }
    );
  });

  const expired = environment.authenticatedContext(
    CUSTOMER_A,
    { email_verified: true }
  ).firestore();
  await assertFails(getDoc(doc(expired, invoicePath)));
});

test('customer A cannot read or modify customer B private records', async () => {
  const customerA = environment.authenticatedContext(
    CUSTOMER_A,
    { email_verified: true }
  ).firestore();
  const customerBInvoice = doc(customerA, customerDoc(CUSTOMER_B, 'invoices/invoice-B'));
  const customerBProfile = doc(customerA, customerDoc(CUSTOMER_B, 'settings/businessProfile'));

  await assertFails(getDoc(customerBInvoice));
  await assertFails(getDoc(customerBProfile));
  await assertFails(setDoc(customerBInvoice, {
    number: 'TAMPERED',
    amount: 1,
    status: 'Paid',
  }));
  await assertFails(setDoc(customerBProfile, { businessName: 'Tampered' }));
});

test('customers cannot directly read or write private billing collections', async () => {
  const customerA = environment.authenticatedContext(
    CUSTOMER_A,
    { email_verified: true }
  ).firestore();
  const privatePaths = [
    'billingPayments/private-record',
    'paymentAttempts/private-attempt',
    'billingPrivate/provider-data',
  ];

  for (const path of privatePaths) {
    const reference = doc(customerA, customerDoc(CUSTOMER_A, path));
    await assertFails(getDoc(reference), `${path} must not be readable by a client`);
    await assertFails(
      setDoc(reference, { injected: true }),
      `${path} must not be writable by a client`
    );
  }
});

test('server-side Admin access and authenticated billing projection work in the emulator', async () => {
  const adminReference = adminDb.doc(
    customerDoc(CUSTOMER_A, 'billingPayments/admin-created-record')
  );
  await adminReference.set({
    plan: 'yearly',
    amount: 299000,
    currency: 'ZAR',
    status: 'paid',
    createdAt: new Date('2026-12-03T10:00:00.000Z'),
    paidAt: new Date('2026-12-03T10:00:00.000Z'),
    reference: 'sensitive-reference-a',
    transactionId: 'sensitive-transaction-a',
    providerMetadata: { customerCode: 'sensitive-provider-metadata' },
    internalMarker: 'internal-document-a',
  });

  const handler = makeBillingHandler();
  const response = makeResponse();
  await handler({
    method: 'GET',
    headers: { authorization: 'Bearer synthetic-token-a' },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.records.length, 2);
  assert.deepEqual(Object.keys(response.body.records[0]), [
    'id',
    'plan',
    'amount',
    'currency',
    'status',
    'paidAt',
    'createdAt',
  ]);
  assert.equal(response.body.records[0].id, 'billing-1');
  const serialized = JSON.stringify(response.body);
  for (const privateValue of [
    'private-provider-reference-A',
    'sensitive-reference-a',
    'sensitive-transaction-a',
    'sensitive-provider-metadata',
    'internal-document-a',
    'private-document-id-A',
    'private-provider-reference-B',
    'private-transaction-B',
    'private-customer-code-B',
  ]) {
    assert.equal(serialized.includes(privateValue), false);
  }

  const unauthorized = makeResponse();
  await handler({ method: 'GET', headers: {} }, unauthorized);
  assert.equal(unauthorized.statusCode, 401);
});

test('unauthenticated and unverified customers cannot use private server data', async () => {
  const invalidAuth = {
    async verifyIdToken() {
      return {
        uid: CUSTOMER_A,
        email: 'customer-a@example.invalid',
        email_verified: false,
      };
    },
  };
  const handler = createBillingHistoryHandler({
    getAdmin: () => ({ db: adminDb }),
    verifyUser: (request) => requireVerifiedUser(request, { auth: invalidAuth }),
  });
  const response = makeResponse();

  await handler({
    method: 'GET',
    headers: { authorization: 'Bearer synthetic-unverified-token' },
  }, response);
  assert.equal(response.statusCode, 403);
  assert.equal(response.body.records, undefined);
});
