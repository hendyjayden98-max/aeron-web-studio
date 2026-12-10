import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import {
  addBillingPeriod,
  PaymentError,
  PLANS,
  validateVerifiedTransaction,
} from './payment-core.js';

function dateFrom(value) {
  if (value instanceof Date) return value;
  if (value && typeof value.toDate === 'function') return value.toDate();
  return null;
}

function verifiedPaidAt(transaction) {
  const date = new Date(transaction.paid_at || '');
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

export async function activateVerifiedPayment({
  db,
  uid,
  email,
  reference,
  planKey,
  planCode,
  transaction,
  source,
  requireMetadata = true,
}) {
  const plan = Object.hasOwn(PLANS, planKey) ? PLANS[planKey] : null;
  if (!plan) throw new PaymentError(400, 'Payment plan is invalid.');

  const customerRef = db.collection('customers').doc(uid);
  const attemptRef = customerRef.collection('paymentAttempts').doc(reference);
  const subscriptionRef = customerRef.collection('subscriptions').doc('current');
  const historyRef = customerRef.collection('billingPayments').doc(reference);
  const paidAt = verifiedPaidAt(transaction);

  return db.runTransaction(async (tx) => {
    const [attemptSnapshot, subscriptionSnapshot, historySnapshot] = await Promise.all([
      tx.get(attemptRef),
      tx.get(subscriptionRef),
      tx.get(historyRef),
    ]);

    if (!attemptSnapshot.exists) {
      throw new PaymentError(404, 'Payment attempt was not found.');
    }

    const attempt = attemptSnapshot.data();
    if (
      attempt.uid !== uid ||
      attempt.reference !== reference ||
      attempt.plan !== planKey ||
      attempt.planCode !== planCode ||
      attempt.amount !== plan.amount ||
      attempt.currency !== plan.currency ||
      !validateVerifiedTransaction(attempt, transaction, email, { requireMetadata })
    ) {
      throw new PaymentError(400, 'Payment details did not match the original request.');
    }

    if (attempt.status === 'paid' || historySnapshot.exists) {
      return { alreadyProcessed: true };
    }
    if (!['pending', 'initialized'].includes(attempt.status)) {
      throw new PaymentError(409, 'Payment attempt is not eligible for confirmation.');
    }

    const previous = subscriptionSnapshot.exists ? subscriptionSnapshot.data() : {};
    const previousExpiry = dateFrom(previous.expiresAt);
    const previousWasVerifiedActive =
      previous.verificationSource === 'paystack_verified' &&
      previous.status === 'active' &&
      previousExpiry > paidAt;
    const periodStart =
      previousWasVerifiedActive
        ? previousExpiry
        : paidAt;
    const expiresAt = addBillingPeriod(periodStart, planKey);

    tx.update(attemptRef, {
      status: 'paid',
      transactionId: transaction.id,
      paidAt: Timestamp.fromDate(paidAt),
      updatedAt: FieldValue.serverTimestamp(),
      verificationSource: source,
    });
    tx.set(historyRef, {
      reference,
      plan: planKey,
      amount: plan.amount,
      currency: plan.currency,
      status: 'paid',
      transactionId: transaction.id,
      paidAt: Timestamp.fromDate(paidAt),
      createdAt: FieldValue.serverTimestamp(),
      provider: 'paystack',
    });
    tx.set(subscriptionRef, {
      plan: planKey,
      status: 'active',
      paymentStatus: 'paid',
      verificationSource: 'paystack_verified',
      startedAt: previousWasVerifiedActive && previous.startedAt
        ? previous.startedAt
        : Timestamp.fromDate(periodStart),
      expiresAt: Timestamp.fromDate(expiresAt),
      lastPaymentReference: reference,
      cancelAtPeriodEnd: previousWasVerifiedActive
        ? previous.cancelAtPeriodEnd === true
        : false,
      checkoutReference: FieldValue.delete(),
      checkoutExpiresAt: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    return { alreadyProcessed: false, expiresAt };
  });
}


export async function markPaymentAttemptFailed({
  db,
  uid,
  reference,
  recordHistory = false,
}) {
  const customerRef = db.collection('customers').doc(uid);
  const attemptRef = customerRef.collection('paymentAttempts').doc(reference);
  const subscriptionRef = customerRef.collection('subscriptions').doc('current');
  const historyRef = customerRef.collection('billingPayments').doc(`failed_${reference}`);

  await db.runTransaction(async (tx) => {
    const reads = [
      tx.get(attemptRef),
      tx.get(subscriptionRef),
    ];

    if (recordHistory) reads.push(tx.get(historyRef));

    const [snapshot, subscriptionSnapshot, historySnapshot] =
      await Promise.all(reads);

    if (!snapshot.exists) return;

    const attempt = snapshot.data();

    if (!['pending', 'initialized'].includes(attempt.status)) return;

    tx.update(attemptRef, {
      status: 'failed',
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (recordHistory && !historySnapshot.exists) {
      tx.create(historyRef, {
        reference,
        plan: attempt.plan,
        amount: attempt.amount,
        currency: attempt.currency,
        status: 'failed',
        provider: 'paystack',
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    if (subscriptionSnapshot.exists) {
      const subscription = subscriptionSnapshot.data();
      const updates = {};

      if (
        subscription.verificationSource === 'paystack_verified' &&
        subscription.status === 'active'
      ) {
        updates.paymentStatus = 'past_due';
      }

      if (subscription.checkoutReference === reference) {
        updates.checkoutReference = FieldValue.delete();
        updates.checkoutExpiresAt = FieldValue.delete();
      }

      if (Object.keys(updates).length > 0) {
        updates.updatedAt = FieldValue.serverTimestamp();
        tx.set(subscriptionRef, updates, { merge: true });
      }
    }
  });
}
