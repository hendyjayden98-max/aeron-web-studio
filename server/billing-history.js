import { PaymentError } from './payment-core.js';

export const BILLING_HISTORY_LIMIT = 50;

const PLANS = new Set(['monthly', 'yearly']);
const CURRENCIES = new Set(['ZAR', 'USD', 'GBP', 'EUR']);
const STATUSES = new Set(['paid', 'failed']);

function safeDate(value) {
  let date;
  if (value instanceof Date) date = value;
  else if (value && typeof value.toDate === 'function') date = value.toDate();
  else if (typeof value === 'string' || typeof value === 'number') date = new Date(value);
  else return null;
  return date instanceof Date && !Number.isNaN(date.getTime())
    ? date.toISOString()
    : null;
}

export function projectBillingHistory(documents) {
  return documents.slice(0, BILLING_HISTORY_LIMIT).map((document, index) => {
    const data = document.data();
    return {
      id: `billing-${index + 1}`,
      plan: PLANS.has(data.plan) ? data.plan : null,
      amount: Number.isSafeInteger(data.amount) && data.amount >= 0
        ? data.amount
        : null,
      currency: CURRENCIES.has(data.currency) ? data.currency : null,
      status: STATUSES.has(data.status) ? data.status : 'unknown',
      paidAt: safeDate(data.paidAt),
      createdAt: safeDate(data.createdAt),
    };
  });
}

export function createBillingHistoryHandler({
  getAdmin,
  verifyUser,
} = {}) {
  return async function billingHistoryHandler(req, res) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ error: 'Method not allowed.' });
    }

    try {
      if (typeof getAdmin !== 'function' || typeof verifyUser !== 'function') {
        throw new Error('Billing history dependencies are not configured.');
      }
      const user = await verifyUser(req);
      if (!user?.uid) throw new PaymentError(401, 'Authentication required.');
      const { db } = getAdmin();
      const snapshot = await db.collection('customers').doc(user.uid)
        .collection('billingPayments')
        .orderBy('createdAt', 'desc')
        .limit(BILLING_HISTORY_LIMIT + 1)
        .get();
      const limited = snapshot.docs.length > BILLING_HISTORY_LIMIT;
      return res.status(200).json({
        records: projectBillingHistory(snapshot.docs),
        limited,
      });
    } catch (error) {
      if (error instanceof PaymentError) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error('Billing history request failed.');
      return res.status(500).json({ error: 'Could not load billing history.' });
    }
  };
}
