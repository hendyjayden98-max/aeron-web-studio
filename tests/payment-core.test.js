import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  addBillingPeriod,
  getPaystackConfig,
  getPlanConfig,
  hasActiveSubscription,
  PaymentError,
  validateProviderPlan,
  validateVerifiedTransaction,
  verifyPaystackSignature,
} from '../server/payment-core.js';
import {
  activateVerifiedPayment,
  markPaymentAttemptFailed,
} from '../server/subscription-service.js';

function makeDocumentStore(initial = {}) {
  const store = new Map(Object.entries(initial));

  function document(path) {
    return {
      path,
      collection(name) {
        return collection(`${path}/${name}`);
      },
    };
  }

  function collection(path) {
    return { doc: (id) => document(`${path}/${id}`) };
  }

  const db = {
    collection,
    async runTransaction(callback) {
      const tx = {
        async get(ref) {
          return {
            exists: store.has(ref.path),
            data: () => store.get(ref.path),
          };
        },
        update(ref, value) {
          store.set(ref.path, { ...store.get(ref.path), ...value });
        },
        create(ref, value) {
          if (store.has(ref.path)) throw new Error('Document already exists.');
          store.set(ref.path, value);
        },
        set(ref, value, options = {}) {
          store.set(
            ref.path,
            options.merge ? { ...store.get(ref.path), ...value } : value
          );
        },
      };
      return callback(tx);
    },
  };

  return { db, store };
}

test('requires explicit Paystack mode and a matching key prefix', () => {
  assert.equal(
    getPaystackConfig({
      PAYSTACK_MODE: 'test',
      PAYSTACK_SECRET_KEY: 'sk_test_placeholder',
    }).mode,
    'test'
  );
  assert.throws(
    () => getPaystackConfig({
      PAYSTACK_MODE: 'test',
      PAYSTACK_SECRET_KEY: 'sk_live_placeholder',
    }),
    PaymentError
  );
  assert.throws(
    () => getPaystackConfig({
      PAYSTACK_MODE: 'live',
      PAYSTACK_SECRET_KEY: 'sk_test_placeholder',
    }),
    PaymentError
  );
  assert.throws(
    () => getPaystackConfig({
      PAYSTACK_MODE: 'test',
      PAYSTACK_SECRET_KEY: 'sk_test_',
    }),
    PaymentError
  );
});

test('requires configured plans and validates provider price and interval', () => {
  const plan = getPlanConfig('yearly', {
    PAYSTACK_YEARLY_PLAN: 'PLN_TEST_YEARLY',
  });
  assert.equal(plan.amount, 299000);
  assert.equal(plan.currency, 'ZAR');
  assert.equal(validateProviderPlan(plan, {
    plan_code: 'PLN_TEST_YEARLY',
    amount: 299000,
    currency: 'ZAR',
    interval: 'annually',
  }), true);
  assert.equal(validateProviderPlan(plan, {
    plan_code: 'PLN_TEST_YEARLY',
    amount: 29900,
    currency: 'ZAR',
    interval: 'annually',
  }), false);
  assert.throws(() => getPlanConfig('monthly', {}), PaymentError);
  assert.throws(
    () => getPlanConfig('toString', { PAYSTACK_MONTHLY_PLAN: 'ignored' }),
    PaymentError
  );
});

test('validates Paystack webhook signatures against the raw payload', () => {
  const body = Buffer.from('{"event":"charge.success"}');
  const secret = 'test-secret-placeholder';
  const signature = createHmac('sha512', secret).update(body).digest('hex');
  assert.equal(verifyPaystackSignature(body, signature, secret), true);
  assert.equal(verifyPaystackSignature(body, `${signature.slice(0, -1)}0`, secret), false);
  assert.equal(verifyPaystackSignature(Buffer.from('{}'), signature, secret), false);
});

test('rejects transaction mismatches and requires metadata for initial payments', () => {
  const attempt = {
    uid: 'customer-uid',
    reference: 'pc_123',
    plan: 'monthly',
    planCode: 'PLN_TEST_MONTHLY',
    amount: 29900,
    currency: 'ZAR',
  };
  const transaction = {
    status: 'success',
    reference: attempt.reference,
    amount: attempt.amount,
    currency: attempt.currency,
    customer: { email: 'customer@example.com' },
    plan_object: { plan_code: attempt.planCode },
    metadata: {
      firebase_uid: attempt.uid,
      plan: attempt.plan,
      product: 'PayChase',
    },
  };

  assert.equal(validateVerifiedTransaction(attempt, transaction, 'customer@example.com'), true);
  assert.equal(validateVerifiedTransaction(
    attempt,
    { ...transaction, amount: 1 },
    'customer@example.com'
  ), false);
  assert.equal(validateVerifiedTransaction(
    attempt,
    { ...transaction, currency: 'USD' },
    'customer@example.com'
  ), false);
  assert.equal(validateVerifiedTransaction(
    attempt,
    {
      ...transaction,
      metadata: { ...transaction.metadata, firebase_uid: 'another-user' },
    },
    'customer@example.com'
  ), false);
  assert.equal(validateVerifiedTransaction(
    attempt,
    { ...transaction, metadata: {} },
    'customer@example.com'
  ), false);
  assert.equal(validateVerifiedTransaction(
    attempt,
    { ...transaction, metadata: {} },
    'customer@example.com',
    { requireMetadata: false }
  ), true);
});

test('calculates calendar billing periods and expires access at the period boundary', () => {
  assert.equal(
    addBillingPeriod(new Date('2025-01-31T12:00:00.000Z'), 'monthly').toISOString(),
    '2025-02-28T12:00:00.000Z'
  );
  assert.equal(
    addBillingPeriod(new Date('2024-02-29T12:00:00.000Z'), 'yearly').toISOString(),
    '2025-02-28T12:00:00.000Z'
  );
  assert.equal(hasActiveSubscription({
    status: 'active',
    verificationSource: 'paystack_verified',
    expiresAt: new Date('2025-02-01T00:00:00.000Z'),
  }, new Date('2025-01-01T00:00:00.000Z')), true);
  assert.equal(hasActiveSubscription({
    status: 'active',
    verificationSource: 'paystack_verified',
    expiresAt: new Date('2025-01-01T00:00:00.000Z'),
  }, new Date('2025-01-01T00:00:00.000Z')), false);
  assert.equal(hasActiveSubscription({
    status: 'active',
    verificationSource: 'paystack_verified',
    paymentStatus: 'past_due',
    cancelAtPeriodEnd: true,
    expiresAt: new Date('2025-02-01T00:00:00.000Z'),
  }, new Date('2025-01-01T00:00:00.000Z')), true);
});

test('activates a verified payment exactly once and records its billing period', async () => {
  const uid = 'customer-uid';
  const reference = 'pc_123';
  const email = 'customer@example.com';
  const planCode = 'PLN_TEST_MONTHLY';
  const paidAt = new Date('2025-01-31T12:00:00.000Z');
  const attemptPath = `customers/${uid}/paymentAttempts/${reference}`;
  const { db, store } = makeDocumentStore({
    [attemptPath]: {
      uid,
      email,
      reference,
      plan: 'monthly',
      planCode,
      amount: 29900,
      currency: 'ZAR',
      status: 'initialized',
    },
  });
  const transaction = {
    id: 'provider-transaction-1',
    status: 'success',
    reference,
    amount: 29900,
    currency: 'ZAR',
    paid_at: paidAt.toISOString(),
    customer: { email },
    plan_object: { plan_code: planCode },
    metadata: { firebase_uid: uid, plan: 'monthly', product: 'PayChase' },
  };
  const input = {
    db,
    uid,
    email,
    reference,
    planKey: 'monthly',
    planCode,
    transaction,
    source: 'test',
  };

  const first = await activateVerifiedPayment(input);
  const second = await activateVerifiedPayment(input);
  const subscription = store.get(`customers/${uid}/subscriptions/current`);

  assert.equal(first.alreadyProcessed, false);
  assert.equal(second.alreadyProcessed, true);
  assert.equal(subscription.status, 'active');
  assert.equal(subscription.verificationSource, 'paystack_verified');
  assert.equal(subscription.expiresAt.toDate().toISOString(), '2025-02-28T12:00:00.000Z');
  assert.equal(store.get(`customers/${uid}/billingPayments/${reference}`).status, 'paid');
});

test('records failed renewals idempotently without removing access before expiry', async () => {
  const uid = 'customer-uid';
  const reference = 'pc_failed-reference';
  const attemptPath = `customers/${uid}/paymentAttempts/${reference}`;
  const subscriptionPath = `customers/${uid}/subscriptions/current`;
  const { db, store } = makeDocumentStore({
    [attemptPath]: {
      uid,
      reference,
      plan: 'monthly',
      amount: 29900,
      currency: 'ZAR',
      status: 'initialized',
    },
    [subscriptionPath]: {
      status: 'active',
      verificationSource: 'paystack_verified',
      paymentStatus: 'paid',
      expiresAt: new Date('2025-02-01T00:00:00.000Z'),
    },
  });

  await markPaymentAttemptFailed({ db, uid, reference, recordHistory: true });
  await markPaymentAttemptFailed({ db, uid, reference, recordHistory: true });

  assert.equal(store.get(attemptPath).status, 'failed');
  assert.equal(store.get(subscriptionPath).paymentStatus, 'past_due');
  assert.equal(store.get(`customers/${uid}/billingPayments/failed_${reference}`).status, 'failed');
  assert.equal(hasActiveSubscription(store.get(subscriptionPath), new Date('2025-01-15T00:00:00.000Z')), true);
});
