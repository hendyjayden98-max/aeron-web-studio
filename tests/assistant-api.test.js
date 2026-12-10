import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistantChatHandler } from '../api/assistant-chat.js';
import { createAssistantConsentHandler } from '../api/assistant-consent.js';
import {
  AI_DISCLOSURE_VERSION,
  AI_LIMITS,
  collectCustomerContext,
  consumeAIRequestAllowance,
  createProviderIdempotencyKey,
  getAIAvailability,
  parseAssistantRequest,
  selectCustomerDataSources,
} from '../server/assistant-service.js';
import { PaymentError } from '../server/payment-core.js';

const uid = 'synthetic-customer-a';
const validEnv = {
  PAYCHASE_AI_ENABLED: 'true',
  PAYCHASE_AI_PRIVACY_APPROVED: 'true',
  OPENAI_API_KEY: 'test-key-not-a-credential',
  OPENAI_MODEL: 'test-model',
};

function makeDb({ documents = {}, collections = {} } = {}) {
  const documentStore = new Map(Object.entries(documents));
  const collectionStore = new Map(
    Object.entries(collections).map(([path, rows]) => [path, rows])
  );
  const reads = [];
  const writes = [];

  function snapshot(path) {
    const data = documentStore.get(path);
    return {
      exists: data !== undefined,
      data: () => data,
    };
  }

  function document(path) {
    return {
      path,
      get: async () => snapshot(path),
      set: async (value, options = {}) => {
        const previous = documentStore.get(path) || {};
        documentStore.set(path, options.merge ? { ...previous, ...value } : value);
        writes.push(path);
      },
      collection: (name) => collection(`${path}/${name}`),
    };
  }

  function collection(path) {
    return {
      doc: (id) => document(`${path}/${id}`),
      select: (...fields) => query(path, { fields }),
      count: () => query(path, { count: true }),
      where: (_field, _operator, id) => query(path, { documentId: id }),
    };
  }

  function query(path, state = {}) {
    const current = { ...state };
    return {
      select: (...fields) => query(path, { ...current, fields }),
      where: (_field, _operator, id) => query(path, { ...current, documentId: id }),
      limit: (size) => query(path, { ...current, limit: size }),
      get: async () => {
        reads.push(path);
        let rows = collectionStore.get(path) || [];
        if (current.count) return { data: () => ({ count: rows.length }) };

        if (current.documentId) {
          const documentPath = `${path}/${current.documentId}`;
          const storedDocument = documentStore.get(documentPath);
          rows = storedDocument === undefined
            ? rows.filter((row) => row.id === current.documentId)
            : [{ id: current.documentId, data: storedDocument }];
        }
        const filtered = rows;
        const docs = filtered.slice(0, current.limit ?? filtered.length).map((row) => ({
          id: row.id,
          data: () => current.fields
            ? Object.fromEntries(current.fields.map((field) => [field, row.data[field]]))
            : row.data,
        }));
        return { docs, empty: docs.length === 0 };
      },
    };
  }

  return {
    db: {
      collection,
      async runTransaction(callback) {
        return callback({
          get: async (ref) => {
            reads.push(ref.path);
            return snapshot(ref.path);
          },
          set(ref, value, options = {}) {
            const previous = documentStore.get(ref.path) || {};
            documentStore.set(ref.path, options.merge ? { ...previous, ...value } : value);
            writes.push(ref.path);
          },
        });
      },
    },
    documentStore,
    reads,
    writes,
  };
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

function activeSubscription() {
  return {
    status: 'active',
    verificationSource: 'paystack_verified',
    expiresAt: new Date(Date.now() + 86400000),
  };
}

function makeRequest(method, body) {
  return { method, headers: {}, body };
}

test('AI is unavailable unless enabled, configured, and privacy-approved by the owner', () => {
  assert.equal(getAIAvailability({}).available, false);
  assert.equal(getAIAvailability({
    ...validEnv,
    PAYCHASE_AI_PRIVACY_APPROVED: 'false',
  }).available, false);
  assert.equal(getAIAvailability(validEnv).available, true);
  assert.throws(
    () => parseAssistantRequest({
      message: 'Please help',
      requestId: '00000000-0000-4000-8000-000000000001',
      uid: 'another-customer',
    }),
    (error) => error instanceof PaymentError && error.status === 400
  );
  assert.throws(
    () => parseAssistantRequest({
      message: 'password: unsafe-value',
      requestId: '00000000-0000-4000-8000-000000000001',
    }),
    (error) => error instanceof PaymentError && error.status === 400
  );
  assert.equal(parseAssistantRequest({
    message: 'Please help customer@example.invalid',
    requestId: '00000000-0000-4000-8000-000000000001',
  }).message.includes('customer@example.invalid'), false);
});

test('AI never loads private subscription billing history as conversational context', () => {
  assert.deepEqual(selectCustomerDataSources('Show my subscription payment history'), [
    'subscription',
  ]);
  assert.deepEqual(selectCustomerDataSources('How much money did I receive this month?'), [
    'financialSummary',
  ]);
});

test('financial context is UID-scoped, aggregate-only, and excludes client identity and free text', async () => {
  const customerPath = `customers/${uid}`;
  const today = new Date().toISOString().slice(0, 10);
  const { db, reads } = makeDb({
    documents: {
      [`${customerPath}/settings/preferences`]: { currency: 'ZAR' },
    },
    collections: {
      [`${customerPath}/invoices`]: [{
        id: 'invoice-1',
        data: {
          amount: 125,
          dueDate: today,
          status: 'Pending',
          number: 'INV-1001',
          client: 'Synthetic client',
          clientId: 'client-1',
          clientName: 'Synthetic client',
          description: 'private invoice note',
        },
      }],
      [`${customerPath}/payments`]: [{
        id: 'payment-1',
        data: {
          amount: 25,
          date: today,
          invoiceId: 'invoice-1',
          status: 'recorded',
          reference: 'private-payment-reference',
        },
      }],
      [`${customerPath}/expenses`]: [{
        id: 'expense-1',
        data: { amount: 5, date: today },
      }],
      [`${customerPath}/clients`]: [{
        id: 'client-1',
        data: { name: 'Synthetic client', email: 'client@example.invalid' },
      }],
    },
  });

  const context = await collectCustomerContext(db, uid, 'Show invoices and clients');
  const serialized = JSON.stringify(context);

  assert.equal(context.data.financialSummary.invoices.outstandingBalance, 100);
  assert.equal(context.data.financialSummary.currentMonthSummary.received, 25);
  assert.equal(context.data.financialSummary.currentMonthSummary.expenses, 5);
  assert.equal(context.data.financialSummary.invoices.attention.length, 1);
  assert.equal(
    context.data.financialSummary.invoices.attention[0].invoiceNumber,
    'INV-1001'
  );
  assert.deepEqual(context.data.clients, { count: 1 });
  assert.equal(serialized.includes('Synthetic client'), false);
  assert.equal(serialized.includes('client@example.invalid'), false);
  assert.equal(serialized.includes('private invoice note'), false);
  assert.equal(serialized.includes('private-payment-reference'), false);
  assert.equal(Object.hasOwn(context.data, 'invoices'), false);
  assert.equal(reads.every((path) => path.startsWith(`${customerPath}/`)), true);
});

test('financial summary uses realistic records from one synthetic Firestore customer', async () => {
  const customerPath = `customers/${uid}`;
  const now = new Date();
  const dateInMonth = (offset, day = 10) => new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth() + offset,
    day
  )).toISOString().slice(0, 10);
  const addDays = (date, days) => {
    const result = new Date(`${date}T00:00:00.000Z`);
    result.setUTCDate(result.getUTCDate() + days);
    return result.toISOString().slice(0, 10);
  };
  const today = now.toISOString().slice(0, 10);
  const { db, reads } = makeDb({
    documents: {
      [`${customerPath}/settings/preferences`]: { currency: 'ZAR' },
    },
    collections: {
      [`${customerPath}/invoices`]: [
        {
          id: 'invoice-open-2026-041',
          data: {
            amount: 1200,
            dueDate: addDays(today, 5),
            status: 'Pending',
            number: 'INV-2026-041',
            clientId: 'client-014',
            client: 'Synthetic Bakery',
          },
        },
        {
          id: 'invoice-paid-2026-039',
          data: {
            amount: 400,
            dueDate: addDays(today, -10),
            status: 'Paid',
            number: 'INV-2026-039',
            clientId: 'client-008',
          },
        },
      ],
      [`${customerPath}/payments`]: [
        {
          id: 'payment-2026-101',
          data: {
            amount: 250,
            date: dateInMonth(0),
            invoiceId: 'invoice-open-2026-041',
            status: 'recorded',
            transactionId: 'synthetic-reference-101',
          },
        },
        {
          id: 'duplicate-payment-2026-101',
          data: {
            amount: 250,
            date: dateInMonth(0),
            invoiceId: 'invoice-open-2026-041',
            status: 'recorded',
            transactionId: 'synthetic-reference-101',
          },
        },
        {
          id: 'failed-payment-2026-102',
          data: {
            amount: 800,
            date: dateInMonth(0),
            status: 'failed',
          },
        },
        {
          id: 'refund-2026-103',
          data: {
            amount: 25,
            date: dateInMonth(0),
            reference: 'synthetic-refund-103',
            type: 'refund',
          },
        },
        {
          id: 'payment-2026-090',
          data: {
            amount: 500,
            date: dateInMonth(-1),
            status: 'paid',
            transactionId: 'synthetic-reference-090',
          },
        },
        {
          id: 'payment-2026-080',
          data: {
            amount: 300,
            date: dateInMonth(-2),
            status: 'successful',
            transactionId: 'synthetic-reference-080',
          },
        },
      ],
      [`${customerPath}/expenses`]: [
        { id: 'expense-2026-051', data: { amount: 80, date: dateInMonth(0) } },
        { id: 'expense-2026-052', data: { amount: 20, date: dateInMonth(0) } },
        { id: 'expense-2026-040', data: { amount: 75, date: dateInMonth(-1) } },
        { id: 'expense-2026-030', data: { amount: 40, date: dateInMonth(-2) } },
      ],
      [`${customerPath}/clients`]: [
        { id: 'client-014', data: { name: 'Synthetic Bakery' } },
        { id: 'client-008', data: { name: 'Synthetic Studio' } },
      ],
    },
  });

  const context = await collectCustomerContext(
    db,
    uid,
    'Give me my financial summary for this month'
  );
  const { financialSummary } = context.data;
  const serialized = JSON.stringify(context);

  assert.equal(financialSummary.currentMonthSummary.received, 225);
  assert.equal(financialSummary.currentMonthSummary.expenses, 100);
  assert.equal(financialSummary.previousMonthSummary.received, 500);
  assert.equal(financialSummary.previousMonthSummary.expenses, 75);
  assert.equal(financialSummary.invoices.outstandingBalance, 950);
  assert.equal(financialSummary.invoices.unpaidCount, 1);
  assert.equal(financialSummary.lifetime.paidInvoiceValue, 400);
  assert.equal(financialSummary.comparison.receivedChange, -275);
  assert.equal(financialSummary.trends.available, true);
  assert.equal(financialSummary.diagnostics.excludedDuplicates, 1);
  assert.equal(financialSummary.diagnostics.excludedFailedPayments, 1);
  assert.equal(serialized.includes('Synthetic Bakery'), false);
  assert.equal(serialized.includes('synthetic-reference-101'), false);
  assert.equal(reads.length > 0, true);
  assert.equal(reads.every((path) => path.startsWith(`${customerPath}/`)), true);
});

test('financial context with a truncated collection withholds account-wide receipt totals', async () => {
  const customerPath = `customers/${uid}`;
  const payments = Array.from(
    { length: AI_LIMITS.financialRecordsPerCollection + 1 },
    (_unused, index) => ({
      id: `payment-${index}`,
      data: { amount: 1, date: '2025-03-01', status: 'recorded' },
    })
  );
  const { db } = makeDb({
    documents: {
      [`${customerPath}/settings/preferences`]: { currency: 'ZAR' },
    },
    collections: {
      [`${customerPath}/invoices`]: [],
      [`${customerPath}/payments`]: payments,
      [`${customerPath}/expenses`]: [],
    },
  });

  const context = await collectCustomerContext(db, uid, 'How much did I receive this month?');
  const summary = context.data.financialSummary;

  assert.equal(summary.lifetime.recordedNetReceipts, null);
  assert.equal(summary.currentMonthSummary.received, null);
  assert.equal(summary.completeness.received, false);
  assert.equal(summary.warnings.some((warning) => warning.includes('record limit')), true);
});

test('verified entitlement and current consent are required before the provider is called', async () => {
  let providerCalls = 0;
  const { db } = makeDb({
    documents: {
      [`customers/${uid}/subscriptions/current`]: activeSubscription(),
    },
  });
  const handler = createAssistantChatHandler({
    getAdmin: () => ({ db }),
    verifyUser: async () => ({ uid }),
    createClient: () => {
      providerCalls += 1;
      return { responses: { create: async () => ({ output_text: 'should not run' }) } };
    },
    env: validEnv,
  });
  const response = makeResponse();

  await handler(makeRequest('POST', {
    message: 'Show my invoices',
    requestId: '00000000-0000-4000-8000-000000000002',
  }), response);

  assert.equal(response.statusCode, 403);
  assert.equal(providerCalls, 0);
});

test('chat calls the provider only with projected customer data and a stable idempotency key', async () => {
  const customerPath = `customers/${uid}`;
  const requestId = '00000000-0000-4000-8000-000000000003';
  const { db, reads, writes } = makeDb({
    documents: {
      [`${customerPath}/subscriptions/current`]: activeSubscription(),
      [`${customerPath}/aiControls/consent`]: {
        consented: true,
        disclosureVersion: AI_DISCLOSURE_VERSION,
        consentedAt: new Date(),
      },
    },
    collections: {
      [`${customerPath}/invoices`]: [{
        id: 'invoice-1',
        data: {
          amount: 125,
          issueDate: '2025-01-01',
          dueDate: '2025-01-15',
          status: 'Overdue',
          description: 'must not be sent',
        },
      }],
    },
  });
  let providerPayload;
  let providerOptions;
  const handler = createAssistantChatHandler({
    getAdmin: () => ({ db }),
    verifyUser: async () => ({ uid }),
    createClient: () => ({
      responses: {
        async create(payload, options) {
          providerPayload = payload;
          providerOptions = options;
          return { output_text: 'There is one overdue invoice in the supplied sample.' };
        },
      },
    }),
    env: validEnv,
  });
  const response = makeResponse();

  await handler(makeRequest('POST', { message: 'Show overdue invoices', requestId }), response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.reply, 'There is one overdue invoice in the supplied sample.');
  assert.equal(providerPayload.store, false);
  assert.equal(providerPayload.max_output_tokens, AI_LIMITS.outputTokens);
  assert.equal(providerPayload.input.includes('must not be sent'), false);
  assert.equal(providerOptions.headers['Idempotency-Key'].length, 64);
  assert.equal(
    providerOptions.headers['Idempotency-Key'],
    createProviderIdempotencyKey(uid, requestId)
  );
  assert.notEqual(
    createProviderIdempotencyKey(uid, requestId),
    createProviderIdempotencyKey('synthetic-customer-b', requestId)
  );
  assert.equal(reads.every((path) => path.startsWith(`${customerPath}/`)), true);
  assert.equal(writes.includes(`${customerPath}/aiControls/rateLimit`), true);
});

test('authentication failures stop before reading customer data or constructing the provider', async () => {
  let adminCalls = 0;
  let providerCalls = 0;
  const handler = createAssistantChatHandler({
    getAdmin: () => {
      adminCalls += 1;
      throw new Error('must not access Firestore');
    },
    verifyUser: async () => {
      throw new PaymentError(403, 'A verified email address is required.');
    },
    createClient: () => {
      providerCalls += 1;
      return {};
    },
    env: validEnv,
  });
  const response = makeResponse();

  await handler(makeRequest('GET'), response);

  assert.equal(response.statusCode, 403);
  assert.equal(adminCalls, 0);
  assert.equal(providerCalls, 0);
});

test('inactive subscriptions and disabled service configuration block provider access', async () => {
  let providerCalls = 0;
  const { db } = makeDb({
    documents: {
      [`customers/${uid}/subscriptions/current`]: {
        ...activeSubscription(),
        status: 'cancelled',
      },
      [`customers/${uid}/aiControls/consent`]: {
        consented: true,
        disclosureVersion: AI_DISCLOSURE_VERSION,
        consentedAt: new Date(),
      },
    },
  });
  const makeHandler = (env) => createAssistantChatHandler({
    getAdmin: () => ({ db }),
    verifyUser: async () => ({ uid }),
    createClient: () => {
      providerCalls += 1;
      return { responses: { create: async () => ({ output_text: 'not called' }) } };
    },
    env,
  });
  const request = makeRequest('POST', {
    message: 'Show my invoices',
    requestId: '00000000-0000-4000-8000-000000000004',
  });
  const entitlementResponse = makeResponse();
  await makeHandler(validEnv)(request, entitlementResponse);
  assert.equal(entitlementResponse.statusCode, 403);

  const { db: activeDb } = makeDb({
    documents: {
      [`customers/${uid}/subscriptions/current`]: activeSubscription(),
      [`customers/${uid}/aiControls/consent`]: {
        consented: true,
        disclosureVersion: AI_DISCLOSURE_VERSION,
        consentedAt: new Date(),
      },
    },
  });
  const disabledHandler = createAssistantChatHandler({
    getAdmin: () => ({ db: activeDb }),
    verifyUser: async () => ({ uid }),
    createClient: () => {
      providerCalls += 1;
      return { responses: { create: async () => ({ output_text: 'not called' }) } };
    },
    env: { ...validEnv, PAYCHASE_AI_ENABLED: 'false' },
  });
  const disabledResponse = makeResponse();
  await disabledHandler(request, disabledResponse);
  assert.equal(disabledResponse.statusCode, 503);
  assert.equal(providerCalls, 0);
});

test('transactional request limits reject the next request without changing counters', async () => {
  const now = Date.UTC(2025, 0, 2, 12, 0, 0);
  const minuteBucket = Math.floor(now / 60000);
  const dayBucket = Math.floor(now / 86400000);
  const { db, documentStore, writes } = makeDb({
    documents: {
      [`customers/${uid}/aiControls/consent`]: {
        consented: true,
        disclosureVersion: AI_DISCLOSURE_VERSION,
        consentedAt: new Date(),
      },
      [`customers/${uid}/aiControls/rateLimit`]: {
        minuteBucket,
        minuteCount: AI_LIMITS.requestsPerMinute,
        dayBucket,
        dayCount: 1,
      },
    },
  });

  await assert.rejects(
    consumeAIRequestAllowance(db, uid, now),
    (error) => error instanceof PaymentError && error.status === 429
  );
  assert.equal(
    documentStore.get(`customers/${uid}/aiControls/rateLimit`).minuteCount,
    AI_LIMITS.requestsPerMinute
  );
  assert.equal(writes.length, 0);

  const { db: dailyDb } = makeDb({
    documents: {
      [`customers/${uid}/aiControls/consent`]: {
        consented: true,
        disclosureVersion: AI_DISCLOSURE_VERSION,
        consentedAt: new Date(),
      },
      [`customers/${uid}/aiControls/rateLimit`]: {
        minuteBucket,
        minuteCount: 0,
        dayBucket,
        dayCount: AI_LIMITS.requestsPerDay,
      },
    },
  });
  await assert.rejects(
    consumeAIRequestAllowance(dailyDb, uid, now),
    (error) => error instanceof PaymentError && error.status === 429
  );
});

test('rate limits are enforced before potentially expensive financial collection reads', async () => {
  const minuteBucket = Math.floor(Date.now() / 60000);
  const dayBucket = Math.floor(Date.now() / 86400000);
  const customerPath = `customers/${uid}`;
  const { db, reads } = makeDb({
    documents: {
      [`${customerPath}/subscriptions/current`]: activeSubscription(),
      [`${customerPath}/aiControls/consent`]: {
        consented: true,
        disclosureVersion: AI_DISCLOSURE_VERSION,
        consentedAt: new Date(),
      },
      [`${customerPath}/aiControls/rateLimit`]: {
        minuteBucket,
        minuteCount: AI_LIMITS.requestsPerMinute,
        dayBucket,
        dayCount: 1,
      },
    },
  });
  let providerCalls = 0;
  const handler = createAssistantChatHandler({
    getAdmin: () => ({ db }),
    verifyUser: async () => ({ uid }),
    createClient: () => {
      providerCalls += 1;
      return {};
    },
    env: validEnv,
  });
  const response = makeResponse();

  await handler(makeRequest('POST', {
    message: 'How much did I receive this month?',
    requestId: '00000000-0000-4000-8000-000000000006',
  }), response);

  assert.equal(response.statusCode, 429);
  assert.equal(providerCalls, 0);
  assert.equal(reads.some((path) => /\/(invoices|payments|expenses)$/.test(path)), false);
});

test('provider failures return a safe retry message and do not expose provider details', async () => {
  const customerPath = `customers/${uid}`;
  const { db } = makeDb({
    documents: {
      [`${customerPath}/subscriptions/current`]: activeSubscription(),
      [`${customerPath}/aiControls/consent`]: {
        consented: true,
        disclosureVersion: AI_DISCLOSURE_VERSION,
        consentedAt: new Date(),
      },
    },
    collections: {
      [`${customerPath}/invoices`]: [],
    },
  });
  const handler = createAssistantChatHandler({
    getAdmin: () => ({ db }),
    verifyUser: async () => ({ uid }),
    createClient: () => ({
      responses: {
        async create() {
          throw new Error('private provider response data');
        },
      },
    }),
    env: validEnv,
  });
  const response = makeResponse();

  await handler(makeRequest('POST', {
    message: 'Show my invoices',
    requestId: '00000000-0000-4000-8000-000000000005',
  }), response);

  assert.equal(response.statusCode, 502);
  assert.match(response.body.error, /may retry/i);
  assert.equal(response.body.error.includes('private provider response data'), false);
});

test('consent requires the current disclosure and can be withdrawn server-side', async () => {
  const customerPath = `customers/${uid}`;
  const { db, documentStore, writes } = makeDb({
    documents: {
      [`${customerPath}/subscriptions/current`]: activeSubscription(),
    },
  });
  const handler = createAssistantConsentHandler({
    getAdmin: () => ({ db }),
    verifyUser: async () => ({ uid }),
    env: validEnv,
  });
  const acceptedResponse = makeResponse();
  await handler(makeRequest('POST', {
    action: 'accept',
    disclosureVersion: AI_DISCLOSURE_VERSION,
  }), acceptedResponse);
  assert.equal(acceptedResponse.statusCode, 200);
  assert.equal(documentStore.get(`${customerPath}/aiControls/consent`).consented, true);

  const withdrawnResponse = makeResponse();
  await handler(makeRequest('POST', { action: 'withdraw' }), withdrawnResponse);
  assert.equal(withdrawnResponse.statusCode, 200);
  assert.equal(documentStore.get(`${customerPath}/aiControls/consent`).consented, false);
  assert.equal(writes.every((path) => path === `${customerPath}/aiControls/consent`), true);
});
