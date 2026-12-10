import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCurrency,
  isSupportedCurrency,
} from '../src/data/currency.js';

test('formats supported currencies and safely handles an invalid saved currency', () => {
  assert.equal(isSupportedCurrency('ZAR'), true);
  assert.equal(isSupportedCurrency('USD'), true);
  assert.equal(isSupportedCurrency('INVALID'), false);
  assert.match(formatCurrency(299, 'INVALID'), /^R/);
  assert.match(formatCurrency(299, 'USD'), /\$/);
});
