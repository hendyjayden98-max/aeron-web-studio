import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateFinancialMetrics } from '../shared/financials.js';

const now = new Date('2025-03-15T12:00:00.000Z');

test('recorded receipts and invoice balances use distinct, linked records', () => {
  const metrics = calculateFinancialMetrics({
    currency: 'ZAR',
    now,
    invoices: [
      {
        id: 'partial',
        amount: 100,
        dueDate: '2025-03-20',
        status: 'Pending',
        number: 'INV-1001',
        clientId: 'client-a',
      },
      {
        id: 'marked-paid',
        amount: 50,
        dueDate: '2025-03-20',
        status: 'Paid',
        clientId: 'client-b',
      },
    ],
    payments: [
      {
        id: 'received',
        invoiceId: 'partial',
        amount: 30,
        date: '2025-03-01',
        status: 'recorded',
      },
      {
        id: 'failed',
        invoiceId: 'partial',
        amount: 70,
        date: '2025-03-02',
        status: 'failed',
      },
    ],
  });

  assert.equal(metrics.lifetime.recordedNetReceipts, 30);
  assert.equal(metrics.lifetime.paidInvoiceValue, 50);
  assert.equal(metrics.invoices.outstandingBalance, 70);
  assert.equal(metrics.invoices.unpaidCount, 1);
  assert.equal(metrics.invoices.attention[0].invoiceNumber, 'INV-1001');
  assert.equal(metrics.currentMonthSummary.received, 30);
  assert.equal(metrics.diagnostics.excludedFailedPayments, 1);
});

test('duplicate references count once and explicit refunds reduce receipts by refund date', () => {
  const metrics = calculateFinancialMetrics({
    currency: 'ZAR',
    now,
    payments: [
      {
        id: 'payment-1',
        transactionId: 'tx-1',
        amount: 100,
        date: '2025-03-05',
        status: 'success',
      },
      {
        id: 'duplicate',
        transactionId: 'tx-1',
        amount: 100,
        date: '2025-03-05',
        status: 'success',
      },
      {
        id: 'refund',
        reference: 'refund-1',
        amount: 20,
        date: '2025-03-10',
        type: 'refund',
      },
      {
        id: 'partial-refund',
        reference: 'payment-2',
        amount: 100,
        date: '2025-03-06',
        refundAmount: 10,
        refundDate: '2025-03-12',
        status: 'partially_refunded',
      },
      {
        id: 'failed',
        amount: 500,
        date: '2025-03-08',
        status: 'declined',
      },
    ],
  });

  assert.equal(metrics.lifetime.recordedNetReceipts, 170);
  assert.equal(metrics.currentMonthSummary.received, 170);
  assert.equal(metrics.diagnostics.excludedDuplicates, 1);
  assert.equal(metrics.warnings.some((warning) => warning.includes('refund')), true);
});

test('ambiguous refund records make receipt totals unavailable instead of guessed', () => {
  const metrics = calculateFinancialMetrics({
    currency: 'ZAR',
    now,
    payments: [{
      id: 'ambiguous',
      amount: 100,
      date: '2025-03-05',
      status: 'refunded',
    }],
  });

  assert.equal(metrics.lifetime.recordedNetReceipts, null);
  assert.equal(metrics.currentMonthSummary.received, null);
  assert.equal(metrics.completeness.paymentBalances, false);
  assert.equal(metrics.warnings.some((warning) => warning.includes('lack a separate')), true);
});

test('monthly windows use UTC boundaries and compare against the previous calendar month', () => {
  const metrics = calculateFinancialMetrics({
    currency: 'ZAR',
    now,
    payments: [
      { id: 'feb-end', amount: 10, date: '2025-02-28', status: 'success' },
      { id: 'mar-start', amount: 20, date: '2025-03-01', status: 'success' },
      { id: 'apr-start', amount: 300, date: '2025-04-01', status: 'success' },
    ],
    expenses: [
      { id: 'feb-cost', amount: 4, date: '2025-02-28' },
      { id: 'mar-cost', amount: 5, date: '2025-03-01' },
    ],
  });

  assert.equal(metrics.currentMonth, '2025-03');
  assert.equal(metrics.previousMonth, '2025-02');
  assert.equal(metrics.currentMonthSummary.received, 20);
  assert.equal(metrics.previousMonthSummary.received, 10);
  assert.equal(metrics.currentMonthSummary.expenses, 5);
  assert.equal(metrics.comparison.receivedChange, 10);
});

test('trends are exposed only with at least three complete active months', () => {
  const complete = calculateFinancialMetrics({
    currency: 'ZAR',
    now,
    payments: [
      { id: 'oct', amount: 10, date: '2024-10-10' },
      { id: 'dec', amount: 20, date: '2024-12-10' },
      { id: 'feb', amount: 30, date: '2025-02-10' },
    ],
    expenses: [
      { id: 'oct-cost', amount: 4, date: '2024-10-12' },
      { id: 'dec-cost', amount: 5, date: '2024-12-12' },
      { id: 'feb-cost', amount: 6, date: '2025-02-12' },
    ],
  });
  const insufficient = calculateFinancialMetrics({
    currency: 'ZAR',
    now,
    payments: [{ id: 'current', amount: 10, date: '2025-03-01' }],
    expenses: [{ id: 'current-cost', amount: 4, date: '2025-03-02' }],
  });

  assert.equal(complete.trends.available, true);
  assert.equal(complete.trends.months.length, 6);
  assert.equal(complete.trends.months.find((month) => month.month === '2024-10').netCashFlow, 6);
  assert.equal(insufficient.trends.available, false);
  assert.equal(insufficient.comparison.trendAvailable, false);
});

test('currency mismatches and capped collections never produce misleading account totals', () => {
  const mismatch = calculateFinancialMetrics({
    currency: 'ZAR',
    now,
    payments: [
      { id: 'zar', amount: 10, date: '2025-03-01', currency: 'ZAR' },
      { id: 'usd', amount: 20, date: '2025-03-01', currency: 'USD' },
    ],
  });
  assert.equal(mismatch.lifetime.recordedNetReceipts, null);
  assert.equal(mismatch.currentMonthSummary.received, null);

  const capped = calculateFinancialMetrics({
    currency: 'ZAR',
    now,
    payments: [{ id: 'sample', amount: 10, date: '2025-03-01' }],
    completeness: { payments: false },
  });
  assert.equal(capped.lifetime.recordedNetReceipts, null);
  assert.equal(capped.currentMonthSummary.received, null);
  assert.equal(capped.warnings.some((warning) => warning.includes('record limit')), true);
});

test('invalid transaction dates preserve all-time amount but disable monthly results', () => {
  const metrics = calculateFinancialMetrics({
    currency: 'ZAR',
    now,
    payments: [{ id: 'undated', amount: 35, status: 'recorded' }],
  });

  assert.equal(metrics.lifetime.recordedNetReceipts, 35);
  assert.equal(metrics.currentMonthSummary.received, null);
  assert.equal(metrics.completeness.received, false);
});

test('decimal inputs are rounded consistently to currency minor units', () => {
  const metrics = calculateFinancialMetrics({
    currency: 'ZAR',
    now,
    payments: [
      { id: 'half-cent', amount: '1.005', date: '2025-03-01' },
      { id: 'negative-half-cent', amount: '-0.005', date: '2025-03-02' },
    ],
  });

  assert.equal(metrics.lifetime.recordedNetReceipts, 1);
});
