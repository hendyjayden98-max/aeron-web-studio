import { FieldValue } from 'firebase-admin/firestore';
import { hasActiveSubscription, PaymentError } from './payment-core.js';

export function getPrivateSubscriptionRef(db, uid) {
  return db
    .collection('customers')
    .doc(uid)
    .collection('billingPrivate')
    .doc('paystackSubscription');
}

export async function savePaystackSubscriptionMapping({
  db,
  uid,
  email,
  plan,
  planCode,
  subscriptionCode,
  emailToken,
}) {
  const ref = getPrivateSubscriptionRef(db, uid);
  await db.runTransaction(async (tx) => {
    const [mappingSnapshot, subscriptionSnapshot] = await Promise.all([
      tx.get(ref),
      tx.get(db.collection('customers').doc(uid).collection('subscriptions').doc('current')),
    ]);

    const existing = mappingSnapshot.exists ? mappingSnapshot.data() : null;
    const currentSubscription = subscriptionSnapshot.exists
      ? subscriptionSnapshot.data()
      : null;

    if (
      existing?.subscriptionCode &&
      existing.subscriptionCode !== subscriptionCode &&
      hasActiveSubscription(currentSubscription)
    ) {
      throw new PaymentError(409, 'An active Paystack subscription is already linked.');
    }

    tx.set(ref, {
      uid,
      email: email.toLowerCase(),
      plan,
      planCode,
      subscriptionCode,
      emailToken,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

export async function markCancellationPending({ db, uid }) {
  const publicRef = db.collection('customers').doc(uid)
    .collection('subscriptions').doc('current');
  await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(publicRef);
    if (!snapshot.exists) throw new PaymentError(404, 'Subscription was not found.');
    const subscription = snapshot.data();
    tx.set(publicRef, {
      status: 'active',
      cancelAtPeriodEnd: true,
      paymentStatus: subscription.paymentStatus || 'paid',
      cancellationRequestedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

export async function recordFailedRenewal({
  db,
  uid,
  reference,
  plan,
  amount,
  currency,
  transactionId,
}) {
  const customerRef = db.collection('customers').doc(uid);
  const ref = customerRef
    .collection('subscriptions').doc('current');
  const historyRef = reference
    ? customerRef.collection('billingPayments').doc(`failed_${reference}`)
    : null;
  await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const historySnapshot = historyRef ? await tx.get(historyRef) : null;
    if (!snapshot.exists) return;
    const subscription = snapshot.data();
    if (subscription.status === 'active') {
      tx.set(ref, {
        paymentStatus: 'past_due',
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    if (historyRef && !historySnapshot.exists) {
      tx.create(historyRef, {
        reference,
        plan,
        amount,
        currency,
        status: 'failed',
        transactionId: transactionId ?? null,
        provider: 'paystack',
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  });
}
