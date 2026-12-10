import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getValidatedPlan,
  initializePaystackTransaction,
  verifyPaystackTransaction,
} from '../server/paystack-client.js';
import { PaymentError } from '../server/payment-core.js';
import { getConfiguredCallbackUrl } from '../server/http.js';

const config = { mode: 'test', secretKey: 'sk_test_placeholder' };

test('requires HTTPS callback URLs outside local test development', () => {
  assert.equal(getConfiguredCallbackUrl({
    PAYSTACK_MODE: 'test',
    PAYSTACK_CALLBACK_URL: 'https://paychase.example.test/',
  }), 'https://paychase.example.test/');
  assert.equal(getConfiguredCallbackUrl({
    PAYSTACK_MODE: 'test',
    PAYSTACK_CALLBACK_URL: 'http://localhost:5173/',
  }), 'http://localhost:5173/');
  assert.throws(() => getConfiguredCallbackUrl({
    PAYSTACK_MODE: 'test',
    PAYSTACK_CALLBACK_URL: 'http://paychase.example.test/',
  }), PaymentError);
});

test('validates configured plan codes against mocked Paystack plan responses', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async (url, options) => {
    assert.match(url, /\/plan\/PLN_TEST_MONTHLY$/);
    assert.equal(options.method, 'GET');
    return new Response(JSON.stringify({
      status: true,
      data: {
        plan_code: 'PLN_TEST_MONTHLY',
        amount: 29900,
        currency: 'ZAR',
        interval: 'monthly',
      },
    }), { status: 200 });
  };

  const plan = await getValidatedPlan('monthly', config, {
    PAYSTACK_MONTHLY_PLAN: 'PLN_TEST_MONTHLY',
  });
  assert.equal(plan.amount, 29900);
  assert.equal(plan.interval, 'monthly');
});

test('rejects a mocked Paystack plan with an unexpected interval or amount', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async () => new Response(JSON.stringify({
    status: true,
    data: {
      plan_code: 'PLN_TEST_YEARLY',
      amount: 299000,
      currency: 'ZAR',
      interval: 'monthly',
    },
  }), { status: 200 });

  await assert.rejects(
    getValidatedPlan('yearly', config, {
      PAYSTACK_YEARLY_PLAN: 'PLN_TEST_YEARLY',
    }),
    PaymentError
  );
});

test('initializes and verifies transactions through mocked Paystack responses', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => {
    globalThis.fetch = originalFetch;
  });
  const requests = [];

  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    const data = String(url).endsWith('/transaction/initialize')
      ? {
          authorization_url: 'https://checkout.example.test/session',
          reference: 'pc_test-reference',
        }
      : {
          status: 'success',
          reference: 'pc_test-reference',
          amount: 29900,
          currency: 'ZAR',
        };
    return new Response(JSON.stringify({ status: true, data }), { status: 200 });
  };

  const initialized = await initializePaystackTransaction({
    email: 'customer@example.com',
    plan: 'PLN_TEST_MONTHLY',
    reference: 'pc_test-reference',
  }, config);
  const verified = await verifyPaystackTransaction('pc_test-reference', config);

  assert.equal(initialized.reference, 'pc_test-reference');
  assert.equal(verified.status, 'success');
  assert.equal(requests.length, 2);
  assert.equal(JSON.parse(requests[0].options.body).plan, 'PLN_TEST_MONTHLY');
  assert.match(requests[1].url, /\/transaction\/verify\/pc_test-reference$/);
  assert.ok(requests.every(({ options }) => options.headers.Authorization === `Bearer ${config.secretKey}`));
});
