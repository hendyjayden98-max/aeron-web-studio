import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BILLING_HISTORY_LIMIT,
  createBillingHistoryHandler,
  projectBillingHistory,
} from '../server/billing-history.js';
import { PaymentError } from '../server/payment-core.js';

function makeResponse() {
  return {
    statusCode: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers = { ...this.headers, [name]: value };
    },
    json(value) {
      this.body = value;
      return this;
    },
  };
}

test('billing projection omits provider references and exposes only safe history fields', () => {
  const record = {
    id: 'real-provider-reference',
    data: () => ({
      plan: 'monthly',
      amount: 29900,
      currency: 'ZAR',
      status: 'paid',
      paidAt: new Date('2025-03-01T10:00:00Z'),
      createdAt: new Date('2025-03-01T10:00:01Z'),
      reference: 'real-provider-reference',
      transactionId: 'private-transaction-id',
      provider: 'paystack',
      emailToken: 'private-token',
      uid: 'another-value',
    }),
  };

  const [projected] = projectBillingHistory([record]);

  assert.deepEqual(Object.keys(projected), [
    'id',
    'plan',
    'amount',
    'currency',
    'status',
    'paidAt',
    'createdAt',
  ]);
  assert.equal(projected.id, 'billing-1');
  assert.equal(projected.paidAt, '2025-03-01T10:00:00.000Z');
  assert.equal(JSON.stringify(projected).includes('real-provider-reference'), false);
  assert.equal(JSON.stringify(projected).includes('private-transaction-id'), false);
  assert.equal(JSON.stringify(projected).includes('private-token'), false);
});

test('billing history API is UID-scoped and limits the server-side query', async () => {
  let queriedPath;
  let requestedLimit;
  const docs = [{
    id: 'provider-ref',
    data: () => ({
      plan: 'yearly',
      amount: 299000,
      currency: 'ZAR',
      status: 'paid',
      createdAt: new Date('2025-03-01T10:00:00Z'),
    }),
  }];
  const handler = createBillingHistoryHandler({
    verifyUser: async () => ({ uid: 'synthetic-user' }),
    getAdmin: () => ({
      db: {
        collection(name) {
          return {
            doc(uid) {
              return {
                collection(child) {
                  queriedPath = `${name}/${uid}/${child}`;
                  return {
                    orderBy(field, direction) {
                      assert.equal(field, 'createdAt');
                      assert.equal(direction, 'desc');
                      return {
                        limit(size) {
                          requestedLimit = size;
                          return { get: async () => ({ docs }) };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        },
      },
    }),
  });
  const response = makeResponse();

  await handler({ method: 'GET' }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(queriedPath, 'customers/synthetic-user/billingPayments');
  assert.equal(requestedLimit, BILLING_HISTORY_LIMIT + 1);
  assert.equal(response.body.records[0].id, 'billing-1');
  assert.equal(JSON.stringify(response.body).includes('provider-ref'), false);
});

test('billing history rejects unauthenticated reads before accessing Admin data', async () => {
  let adminCalls = 0;
  const handler = createBillingHistoryHandler({
    verifyUser: async () => {
      throw new PaymentError(401, 'Authentication required.');
    },
    getAdmin: () => {
      adminCalls += 1;
      throw new Error('must not access Firestore');
    },
  });
  const response = makeResponse();

  await handler({ method: 'GET' }, response);

  assert.equal(response.statusCode, 401);
  assert.equal(adminCalls, 0);
});
