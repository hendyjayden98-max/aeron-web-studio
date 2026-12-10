import test from 'node:test';
import assert from 'node:assert/strict';
import { authErrorMessage, getAuthGateState } from '../src/auth/access-policy.js';
import { assertVerifiedCustomer } from '../src/data/customer-access.js';

test('unauthenticated and unverified users never reach protected dashboard state', () => {
  assert.equal(getAuthGateState({ ready: false }), 'loading');
  assert.equal(getAuthGateState({ ready: true, user: null }), 'anonymous');
  assert.equal(getAuthGateState({
    ready: true,
    user: { uid: 'customer-a', emailVerified: false },
  }), 'verification');
  assert.equal(getAuthGateState({
    ready: true,
    user: { uid: 'customer-a', emailVerified: true },
  }), 'authenticated');
  assert.equal(getAuthGateState({
    ready: true,
    authError: new Error('session failed'),
    user: { uid: 'customer-a', emailVerified: true },
  }), 'error');
});

test('customer data access requires a verified matching UID', () => {
  const customer = { uid: 'customer-a', emailVerified: true };
  assert.doesNotThrow(() => assertVerifiedCustomer(customer, 'customer-a'));
  assert.throws(
    () => assertVerifiedCustomer(customer, 'customer-b'),
    /does not match this customer data/
  );
  assert.throws(
    () => assertVerifiedCustomer({ ...customer, emailVerified: false }, 'customer-a'),
    /Verify your email/
  );
});

test('authentication failures are presented safely and without exposing provider details', () => {
  assert.equal(
    authErrorMessage({ code: 'auth/invalid-credential' }),
    'Email or password is incorrect.'
  );
  assert.match(
    authErrorMessage({ code: 'auth/user-not-found' }),
    /^If an account exists for that email/
  );
  assert.equal(
    authErrorMessage({ code: 'auth/other-reset-error', message: 'private detail' }),
    'Something went wrong. Check your details and try again.'
  );
});
