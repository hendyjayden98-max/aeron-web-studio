import test from 'node:test';
import assert from 'node:assert/strict';
import { requireVerifiedUser } from '../server/firebase-admin.js';
import { PaymentError } from '../server/payment-core.js';

test('server auth rejects missing credentials without contacting Firebase Admin', async () => {
  await assert.rejects(
    requireVerifiedUser({ headers: {} }, {
      auth: { verifyIdToken() { throw new Error('must not be called'); } },
    }),
    (error) => error instanceof PaymentError && error.status === 401
  );
});

test('server auth verifies revocation and requires a verified email identity', async () => {
  const calls = [];
  const auth = {
    async verifyIdToken(token, checkRevoked) {
      calls.push({ token, checkRevoked });
      return {
        uid: 'customer-a',
        email: 'customer@example.com',
        email_verified: true,
      };
    },
  };
  const user = await requireVerifiedUser({
    headers: { authorization: 'Bearer test-token' },
  }, { auth });

  assert.deepEqual(user, { uid: 'customer-a', email: 'customer@example.com' });
  assert.deepEqual(calls, [{ token: 'test-token', checkRevoked: true }]);
  await assert.rejects(
    requireVerifiedUser({
      headers: { authorization: 'Bearer test-token' },
    }, {
      auth: {
        async verifyIdToken() {
          return { uid: 'customer-a', email: 'customer@example.com', email_verified: false };
        },
      },
    }),
    (error) => error instanceof PaymentError && error.status === 403
  );
});

test('server auth does not expose Firebase token verification errors', async () => {
  await assert.rejects(
    requireVerifiedUser({
      headers: { authorization: 'Bearer invalid-token' },
    }, {
      auth: {
        async verifyIdToken() {
          throw new Error('sensitive token detail');
        },
      },
    }),
    (error) => (
      error instanceof PaymentError &&
      error.status === 401 &&
      error.message === 'Authentication could not be verified.'
    )
  );
});
