const SUPPORTED_CURRENCIES = new Set(['ZAR', 'USD', 'GBP', 'EUR']);
const FAILED_PAYMENT_STATES = new Set([
  'cancelled',
  'canceled',
  'declined',
  'failed',
  'failure',
  'pending',
  'processing',
  'void',
  'voided',
]);
const SUCCESSFUL_PAYMENT_STATES = new Set([
  'completed',
  'paid',
  'received',
  'recorded',
  'success',
  'successful',
  'succeeded',
]);

function isValidDateParts(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

export function parseFinancialDate(value) {
  let date;
  if (typeof value === 'string') {
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (dateOnly) {
      const [, yearText, monthText, dayText] = dateOnly;
      const year = Number(yearText);
      const month = Number(monthText);
      const day = Number(dayText);
      return isValidDateParts(year, month, day) ? value : null;
    }
    date = new Date(value);
  } else if (value instanceof Date) {
    date = value;
  } else if (value && typeof value.toDate === 'function') {
    try {
      date = value.toDate();
    } catch {
      return null;
    }
  } else if (typeof value === 'number') {
    date = new Date(value);
  } else {
    return null;
  }

  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  return [
    String(date.getUTCFullYear()).padStart(4, '0'),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function monthKey(date) {
  return date.slice(0, 7);
}

function shiftMonth(month, offset) {
  const [year, monthNumber] = month.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, monthNumber - 1 + offset, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

function toMinorUnits(value) {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && !value.trim())
  ) return null;
  const text = String(value).trim();
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) return null;

  const whole = match[2] || '0';
  const fraction = match[3] ?? match[4] ?? '';
  const exponent = Number(match[5] || 0);
  if (!Number.isInteger(exponent) || Math.abs(exponent) > 100) return null;

  const rawDigits = `${whole}${fraction}`;
  const leadingZeros = rawDigits.match(/^0*/)[0].length;
  const digits = rawDigits.slice(leadingZeros) || '0';
  const decimalPosition = whole.length + exponent + 2 - leadingZeros;
  let minorDigits;
  let roundUp = false;

  if (decimalPosition < 0) {
    minorDigits = '0';
  } else if (decimalPosition === 0) {
    minorDigits = '0';
    roundUp = digits[0] >= '5';
  } else if (decimalPosition >= digits.length) {
    minorDigits = digits + '0'.repeat(decimalPosition - digits.length);
  } else {
    minorDigits = digits.slice(0, decimalPosition) || '0';
    roundUp = digits[decimalPosition] >= '5';
  }

  const minorValue = BigInt(minorDigits) + (roundUp ? 1n : 0n);
  if (minorValue > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const signedValue = Number(minorValue) * (match[1] === '-' ? -1 : 1);
  return Math.abs(signedValue) <= 1e14 ? signedValue : null;
}

function normalizeCurrency(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.trim().toUpperCase();
}

function currencyMatches(record, currency) {
  const recordCurrency = normalizeCurrency(record.currency);
  return !recordCurrency || recordCurrency === currency;
}

function safeInvoiceNumber(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const invoiceNumber = String(value).trim();
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/.test(invoiceNumber)
    ? invoiceNumber
    : null;
}

function paymentIdentity(record) {
  const providerIdentity = record.transactionId || record.reference;
  const identity = providerIdentity || record.id;
  return identity === undefined || identity === null || String(identity) === ''
    ? null
    : `${providerIdentity ? 'external' : 'record'}:${String(identity)}`;
}

function normalizePayment(record) {
  const statusValue = record.status ?? record.paymentStatus;
  const status = typeof statusValue === 'string' ? statusValue.trim().toLowerCase() : '';
  const typeValue = record.type ?? record.recordType ?? record.kind;
  const type = typeof typeValue === 'string' ? typeValue.trim().toLowerCase() : '';
  const amount = toMinorUnits(record.amount);
  if (amount === null) return { error: 'invalidAmount' };
  if (FAILED_PAYMENT_STATES.has(status)) return { excluded: 'failed' };

  const isRefundType = type === 'refund' || type === 'chargeback';
  const isRefundStatus = ['refund', 'refunded', 'partially_refunded', 'reversed', 'chargeback']
    .includes(status);
  if (isRefundStatus && !isRefundType && amount >= 0) {
    const refundAmount = toMinorUnits(record.refundAmount);
    const refundDate = parseFinancialDate(record.refundDate);
    if (
      refundAmount === null ||
      refundAmount <= 0 ||
      refundAmount > amount ||
      !refundDate ||
      (status === 'partially_refunded' && refundAmount >= amount) ||
      (status !== 'partially_refunded' && refundAmount !== amount)
    ) {
      return { error: 'ambiguousRefund' };
    }
    const paymentDate = parseFinancialDate(record.date ?? record.paidAt);
    return {
      events: [
        {
          amount,
          date: paymentDate,
          invoiceId: record.invoiceId === undefined || record.invoiceId === null
            ? null
            : String(record.invoiceId),
          isRefund: false,
        },
        {
          amount: -refundAmount,
          date: refundDate,
          invoiceId: record.invoiceId === undefined || record.invoiceId === null
            ? null
            : String(record.invoiceId),
          isRefund: true,
        },
      ],
      dateError: !paymentDate,
    };
  }
  if (
    status &&
    !FAILED_PAYMENT_STATES.has(status) &&
    !SUCCESSFUL_PAYMENT_STATES.has(status) &&
    !isRefundStatus
  ) {
    return { error: 'unknownPaymentStatus' };
  }

  const date = parseFinancialDate(isRefundType
    ? record.refundDate ?? record.date
    : record.date ?? record.paidAt);
  const signedAmount = isRefundType ? -Math.abs(amount) : amount;
  return {
    events: [{
      amount: signedAmount,
      date,
      invoiceId: record.invoiceId === undefined || record.invoiceId === null
        ? null
        : String(record.invoiceId),
      isRefund: signedAmount < 0,
    }],
    dateError: !date,
  };
}

function analyzePayments(records, currency, collectionComplete) {
  const seen = new Set();
  const events = [];
  const issues = {
    duplicatePayments: 0,
    failedPayments: 0,
    invalidAmounts: 0,
    invalidDates: 0,
    unknownPaymentStatuses: 0,
    ambiguousRefunds: 0,
    currencyMismatches: 0,
    missingPaymentIds: 0,
    refunds: 0,
  };
  let completeForBalance = collectionComplete;
  let completeForMonthly = collectionComplete;

  for (const record of records) {
    const identity = paymentIdentity(record);
    if (!identity) {
      issues.missingPaymentIds += 1;
      completeForBalance = false;
      completeForMonthly = false;
      continue;
    }
    if (seen.has(identity)) {
      issues.duplicatePayments += 1;
      continue;
    }
    seen.add(identity);

    const normalized = normalizePayment(record);
    if (normalized.excluded === 'failed') {
      issues.failedPayments += 1;
      continue;
    }
    if (normalized.error) {
      if (normalized.error === 'invalidAmount') issues.invalidAmounts += 1;
      if (normalized.error === 'unknownPaymentStatus') issues.unknownPaymentStatuses += 1;
      if (normalized.error === 'ambiguousRefund') issues.ambiguousRefunds += 1;
      completeForBalance = false;
      completeForMonthly = false;
      continue;
    }
    if (!currencyMatches(record, currency)) {
      issues.currencyMismatches += 1;
      completeForBalance = false;
      completeForMonthly = false;
      continue;
    }
    events.push(...normalized.events);
    issues.refunds += normalized.events.filter((event) => event.isRefund).length;
    if (normalized.dateError) {
      issues.invalidDates += 1;
      completeForMonthly = false;
    }
  }

  return { events, completeForBalance, completeForMonthly, issues };
}

function analyzeExpenses(records, currency, collectionComplete) {
  const seen = new Set();
  const events = [];
  const issues = {
    duplicateExpenses: 0,
    invalidAmounts: 0,
    invalidDates: 0,
    currencyMismatches: 0,
    missingExpenseIds: 0,
  };
  let completeForTotals = collectionComplete;
  let completeForMonthly = collectionComplete;

  for (const record of records) {
    if (record.id === undefined || record.id === null || String(record.id) === '') {
      issues.missingExpenseIds += 1;
      completeForTotals = false;
      completeForMonthly = false;
      continue;
    }
    const identity = String(record.id);
    if (seen.has(identity)) {
      issues.duplicateExpenses += 1;
      continue;
    }
    seen.add(identity);

    const amount = toMinorUnits(record.amount);
    if (amount === null || amount < 0) {
      issues.invalidAmounts += 1;
      completeForTotals = false;
      completeForMonthly = false;
      continue;
    }
    if (!currencyMatches(record, currency)) {
      issues.currencyMismatches += 1;
      completeForTotals = false;
      completeForMonthly = false;
      continue;
    }
    const date = parseFinancialDate(record.date);
    events.push({ amount, date });
    if (!date) {
      issues.invalidDates += 1;
      completeForMonthly = false;
    }
  }

  return { events, completeForTotals, completeForMonthly, issues };
}

function analyzeInvoices(records, currency, collectionComplete, payments, nowDate) {
  const seen = new Set();
  const invoiceRows = [];
  const issues = {
    invalidAmounts: 0,
    invalidDueDates: 0,
    unknownInvoiceStatuses: 0,
    currencyMismatches: 0,
    missingInvoiceIds: 0,
    duplicateInvoices: 0,
    missingCustomerIdentity: 0,
  };
  let completeForBalances = collectionComplete && payments.completeForBalance;
  let completeForDueDates = collectionComplete && payments.completeForBalance;
  let completeForCustomerCount = collectionComplete && payments.completeForBalance;

  const paymentsByInvoice = new Map();
  for (const payment of payments.events) {
    if (!payment.invoiceId) continue;
    const current = paymentsByInvoice.get(payment.invoiceId) || [];
    current.push(payment);
    paymentsByInvoice.set(payment.invoiceId, current);
  }

  for (const record of records) {
    if (record.id === undefined || record.id === null || String(record.id) === '') {
      issues.missingInvoiceIds += 1;
      completeForBalances = false;
      completeForDueDates = false;
      completeForCustomerCount = false;
      continue;
    }
    const identity = String(record.id);
    if (seen.has(identity)) {
      issues.duplicateInvoices += 1;
      continue;
    }
    seen.add(identity);

    const amount = toMinorUnits(record.amount);
    if (amount === null || amount < 0) {
      issues.invalidAmounts += 1;
      completeForBalances = false;
      completeForDueDates = false;
      completeForCustomerCount = false;
      continue;
    }
    if (!currencyMatches(record, currency)) {
      issues.currencyMismatches += 1;
      completeForBalances = false;
      completeForDueDates = false;
      completeForCustomerCount = false;
      continue;
    }

    const rawStatus = typeof record.status === 'string' ? record.status.trim().toLowerCase() : '';
    const paidStatus = rawStatus === 'paid';
    const unpaidStatus = rawStatus === '' || ['pending', 'overdue', 'unpaid'].includes(rawStatus);
    if (!paidStatus && !unpaidStatus) {
      issues.unknownInvoiceStatuses += 1;
      completeForBalances = false;
      completeForDueDates = false;
      completeForCustomerCount = false;
      continue;
    }

    const dueDate = parseFinancialDate(record.dueDate);
    if (!dueDate) {
      issues.invalidDueDates += 1;
      completeForDueDates = false;
    }
    const linkedPayments = paymentsByInvoice.get(identity) || [];
    const netPayments = linkedPayments.reduce((total, payment) => total + payment.amount, 0);
    const hasRefund = linkedPayments.some((payment) => payment.isRefund);
    const balance = paidStatus && !hasRefund
      ? 0
      : Math.max(0, amount - netPayments);
    const customerIdentity = record.clientId ?? record.client;
    if (
      balance > 0 &&
      (customerIdentity === undefined ||
        customerIdentity === null ||
        String(customerIdentity).trim() === '')
    ) {
      issues.missingCustomerIdentity += 1;
      completeForCustomerCount = false;
    }
    invoiceRows.push({
      amount,
      balance,
      dueDate,
      isOverdue: Boolean(balance > 0 && dueDate && dueDate < nowDate),
      isPaid: balance === 0,
      invoiceNumber: safeInvoiceNumber(record.number),
      customerIdentity: customerIdentity === undefined || customerIdentity === null
        ? ''
        : String(customerIdentity).trim().toLowerCase(),
    });
  }

  const outstandingBalance = invoiceRows.reduce((total, row) => total + row.balance, 0);
  const paidInvoiceValue = invoiceRows
    .filter((row) => row.isPaid)
    .reduce((total, row) => total + row.amount, 0);
  const attentionRows = invoiceRows
    .filter((row) => row.balance > 0 && row.dueDate && row.dueDate <= addDays(nowDate, 7))
    .sort((left, right) => {
      const overdueOrder = Number(right.isOverdue) - Number(left.isOverdue);
      return overdueOrder || left.dueDate.localeCompare(right.dueDate) || right.balance - left.balance;
    })
    .slice(0, 10)
    .map((row, index) => ({
      item: index + 1,
      invoiceNumber: row.invoiceNumber,
      balance: row.balance / 100,
      dueDate: row.dueDate,
      status: row.isOverdue ? 'overdue' : 'due within 7 days',
    }));

  const customersWithBalances = new Set(
    invoiceRows.filter((row) => row.balance > 0 && row.customerIdentity)
      .map((row) => row.customerIdentity)
  );
  const unpaidCount = invoiceRows.filter((row) => row.balance > 0).length;
  const overdueRows = invoiceRows.filter((row) => row.isOverdue);
  const dueDateInvalid = issues.invalidDueDates > 0;

  return {
    completeForBalances,
    completeForDueDates,
    completeForCustomerCount,
    unpaidCount,
    paidCount: invoiceRows.length - unpaidCount,
    paidInvoiceValue: paidInvoiceValue / 100,
    outstandingBalance: outstandingBalance / 100,
    overdueCount: overdueRows.length,
    overdueBalance: overdueRows.reduce((total, row) => total + row.balance, 0) / 100,
    customersWithBalances: completeForCustomerCount
      ? customersWithBalances.size
      : null,
    attention: completeForDueDates && !dueDateInvalid ? attentionRows : [],
    attentionComplete: completeForDueDates && !dueDateInvalid,
    issues,
  };
}

function addDays(date, days) {
  const [year, month, day] = date.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return [
    String(shifted.getUTCFullYear()).padStart(4, '0'),
    String(shifted.getUTCMonth() + 1).padStart(2, '0'),
    String(shifted.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function totalInRange(events, start, end) {
  return events.reduce((total, event) => (
    event.date && event.date >= start && event.date < end
      ? total + event.amount
      : total
  ), 0);
}

function toMoney(minorUnits) {
  return minorUnits / 100;
}

function makeWarnings(paymentIssues, expenseIssues, invoiceIssues, incomplete) {
  const warnings = [];
  if (paymentIssues.failedPayments) {
    warnings.push('Failed, pending, cancelled, and void payment records were excluded from receipts.');
  }
  if (paymentIssues.refunds) {
    warnings.push('Explicit refund or chargeback transactions were subtracted on their recorded dates.');
  }
  if (paymentIssues.duplicatePayments) {
    warnings.push('Duplicate payment records sharing a transaction reference were counted once.');
  }
  if (paymentIssues.ambiguousRefunds) {
    warnings.push('Some refund status records lack a separate refund amount/date; affected totals are unavailable.');
  }
  if (paymentIssues.unknownPaymentStatuses) {
    warnings.push('Some payment records have unsupported statuses; affected totals are unavailable.');
  }
  if (paymentIssues.currencyMismatches || expenseIssues.currencyMismatches || invoiceIssues.currencyMismatches) {
    warnings.push('Records in a different or unsupported currency were not converted or combined.');
  }
  if (paymentIssues.invalidAmounts || expenseIssues.invalidAmounts || invoiceIssues.invalidAmounts) {
    warnings.push('Some financial records have invalid amounts; affected totals are unavailable.');
  }
  if (paymentIssues.invalidDates || expenseIssues.invalidDates) {
    warnings.push('Some transaction dates are missing or invalid; monthly transaction totals are unavailable.');
  }
  if (invoiceIssues.invalidDueDates) {
    warnings.push('Some invoice due dates are missing or invalid; overdue and attention results may be incomplete.');
  }
  if (incomplete) {
    warnings.push('A record limit was reached; account-wide totals are not presented as complete.');
  }
  return warnings;
}

export function calculateFinancialMetrics({
  invoices = [],
  payments = [],
  expenses = [],
  currency: currencyValue,
  now = new Date(),
  completeness = {},
} = {}) {
  const currency = normalizeCurrency(currencyValue);
  if (!currency || !SUPPORTED_CURRENCIES.has(currency)) {
    return {
      available: false,
      reason: 'A supported account currency is not configured.',
      currency: null,
    };
  }

  const today = parseFinancialDate(now);
  if (!today) {
    return {
      available: false,
      reason: 'The current reporting date is unavailable.',
      currency,
    };
  }
  const currentMonth = monthKey(today);
  const previousMonth = shiftMonth(currentMonth, -1);
  const currentMonthStart = `${currentMonth}-01`;
  const currentMonthEnd = `${shiftMonth(currentMonth, 1)}-01`;
  const previousMonthStart = `${previousMonth}-01`;

  const paymentData = analyzePayments(payments, currency, completeness.payments !== false);
  const expenseData = analyzeExpenses(expenses, currency, completeness.expenses !== false);
  const invoiceData = analyzeInvoices(
    invoices,
    currency,
    completeness.invoices !== false,
    paymentData,
    today
  );

  const allTimePayments = paymentData.events.reduce((total, event) => total + event.amount, 0);
  const allTimeExpenses = expenseData.events.reduce((total, event) => total + event.amount, 0);
  const currentIncome = totalInRange(paymentData.events, currentMonthStart, currentMonthEnd);
  const previousIncome = totalInRange(paymentData.events, previousMonthStart, currentMonthStart);
  const currentExpenses = totalInRange(expenseData.events, currentMonthStart, currentMonthEnd);
  const previousExpenses = totalInRange(expenseData.events, previousMonthStart, currentMonthStart);
  const paymentsMonthlyAvailable = paymentData.completeForMonthly;
  const expensesMonthlyAvailable = expenseData.completeForMonthly;
  const invoicesAvailable = invoiceData.completeForBalances;
  const invoiceDueDatesAvailable = invoiceData.attentionComplete;

  const recentMonths = Array.from({ length: 6 }, (_unused, index) => (
    shiftMonth(currentMonth, index - 5)
  ));
  const activeMonths = new Set([
    ...paymentData.events.filter((event) => event.date).map((event) => monthKey(event.date)),
    ...expenseData.events.filter((event) => event.date).map((event) => monthKey(event.date)),
  ]);
  const trendsAvailable =
    paymentsMonthlyAvailable &&
    expensesMonthlyAvailable &&
    recentMonths.filter((month) => activeMonths.has(month)).length >= 3;
  const trends = recentMonths.map((month) => {
    const start = `${month}-01`;
    const end = `${shiftMonth(month, 1)}-01`;
    const received = totalInRange(paymentData.events, start, end);
    const spent = totalInRange(expenseData.events, start, end);
    return {
      month,
      received: paymentsMonthlyAvailable ? toMoney(received) : null,
      expenses: expensesMonthlyAvailable ? toMoney(spent) : null,
      netCashFlow: paymentsMonthlyAvailable && expensesMonthlyAvailable
        ? toMoney(received - spent)
        : null,
      hasRecordedActivity: activeMonths.has(month),
    };
  });

  const currentNet = paymentsMonthlyAvailable && expensesMonthlyAvailable
    ? currentIncome - currentExpenses
    : null;
  const previousNet = paymentsMonthlyAvailable && expensesMonthlyAvailable
    ? previousIncome - previousExpenses
    : null;
  const incomplete =
    completeness.invoices === false ||
    completeness.payments === false ||
    completeness.expenses === false;

  return {
    available: true,
    reportingTimezone: 'UTC',
    currency,
    today,
    currentMonth,
    previousMonth,
    currentMonthSummary: {
      received: paymentsMonthlyAvailable ? toMoney(currentIncome) : null,
      expenses: expensesMonthlyAvailable ? toMoney(currentExpenses) : null,
      netCashFlow: currentNet === null ? null : toMoney(currentNet),
    },
    previousMonthSummary: {
      received: paymentsMonthlyAvailable ? toMoney(previousIncome) : null,
      expenses: expensesMonthlyAvailable ? toMoney(previousExpenses) : null,
      netCashFlow: previousNet === null ? null : toMoney(previousNet),
    },
    comparison: {
      receivedChange: paymentsMonthlyAvailable
        ? toMoney(currentIncome - previousIncome)
        : null,
      expensesChange: expensesMonthlyAvailable
        ? toMoney(currentExpenses - previousExpenses)
        : null,
      netCashFlowChange: currentNet === null || previousNet === null
        ? null
        : toMoney(currentNet - previousNet),
      trendAvailable: trendsAvailable,
    },
    lifetime: {
      recordedNetReceipts: paymentData.completeForBalance ? toMoney(allTimePayments) : null,
      recordedExpenses: expenseData.completeForTotals ? toMoney(allTimeExpenses) : null,
      paidInvoiceValue: invoiceData.completeForBalances ? invoiceData.paidInvoiceValue : null,
    },
    invoices: {
      unpaidCount: invoicesAvailable ? invoiceData.unpaidCount : null,
      paidCount: invoicesAvailable ? invoiceData.paidCount : null,
      outstandingBalance: invoicesAvailable ? invoiceData.outstandingBalance : null,
      overdueCount: invoiceDueDatesAvailable ? invoiceData.overdueCount : null,
      overdueBalance: invoiceDueDatesAvailable ? invoiceData.overdueBalance : null,
      customersWithBalances: invoiceData.completeForCustomerCount
        ? invoiceData.customersWithBalances
        : null,
      attention: invoiceDueDatesAvailable ? invoiceData.attention : [],
    },
    trends: {
      available: trendsAvailable,
      months: trends,
      reason: trendsAvailable ? null : 'At least three months of complete recorded activity are required.',
    },
    completeness: {
      received: paymentsMonthlyAvailable,
      paymentBalances: paymentData.completeForBalance,
      expenses: expensesMonthlyAvailable,
      invoices: invoicesAvailable,
      invoiceDueDates: invoiceDueDatesAvailable,
      customerBalances: invoiceData.completeForCustomerCount,
    },
    warnings: makeWarnings(
      paymentData.issues,
      expenseData.issues,
      invoiceData.issues,
      incomplete
    ),
    diagnostics: {
      excludedFailedPayments: paymentData.issues.failedPayments,
      excludedDuplicates: paymentData.issues.duplicatePayments +
        expenseData.issues.duplicateExpenses +
        invoiceData.issues.duplicateInvoices,
    },
  };
}
