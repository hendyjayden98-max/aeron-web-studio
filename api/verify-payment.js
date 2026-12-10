import { getFirebaseAdmin, requireVerifiedUser } from '../server/firebase-admin.js';
import {
  getPaystackConfig,
  getPlanConfig,
  PaymentError,
  validateVerifiedTransaction,
} from '../server/payment-core.js';
import {
  readRequestBody,
  requirePost,
  sendApiError,
} from '../server/http.js';
import { verifyPaystackTransaction } from '../server/paystack-client.js';
import { activateVerifiedPayment } from '../server/subscription-service.js';

const REFERENCE_PATTERN = /^pc_[0-9a-f-]{36}$/i;

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;

  try {
    const user = await requireVerifiedUser(req);
    const body = readRequestBody(req);
    if (
      Object.keys(body).some((key) => key !== 'reference') ||
      typeof body.reference !== 'string' ||
      !REFERENCE_PATTERN.test(body.reference)
    ) {
      throw new PaymentError(400, 'A valid payment reference is required.');
    }

    const paystackConfig = getPaystackConfig();
    const { db } = getFirebaseAdmin();
    const reference = body.reference;
    const attemptRef = db.collection('customers').doc(user.uid)
      .collection('paymentAttempts').doc(reference);
    const attemptSnapshot = await attemptRef.get();

    if (!attemptSnapshot.exists) {
      throw new PaymentError(404, 'Payment attempt was not found.');
    }

    const attempt = attemptSnapshot.data();
    if (
      attempt.uid !== user.uid ||
      attempt.email?.toLowerCase() !== user.email.toLowerCase() ||
      attempt.reference !== reference
    ) {
      throw new PaymentError(403, 'Payment ownership could not be verified.');
    }

    if (attempt.status === 'paid') {
      return res.status(200).json({
        verified: true,
        alreadyProcessed: true,
        reference,
      });
    }
    if (!['pending', 'initialized'].includes(attempt.status)) {
      throw new PaymentError(409, 'Payment attempt is not eligible for verification.');
    }

    const plan = getPlanConfig(attempt.plan);
    if (
      attempt.planCode !== plan.planCode ||
      attempt.amount !== plan.amount ||
      attempt.currency !== plan.currency
    ) {
      throw new PaymentError(409, 'Stored payment details do not match configured pricing.');
    }

    const transaction = await verifyPaystackTransaction(reference, paystackConfig);
    if (!validateVerifiedTransaction(attempt, transaction, user.email)) {
      throw new PaymentError(400, 'Payment details did not match the original request.');
    }

    const result = await activateVerifiedPayment({
      db,
      uid: user.uid,
      email: user.email,
      reference,
      planKey: attempt.plan,
      planCode: attempt.planCode,
      transaction,
      source: 'customer_verification',
    });

    return res.status(200).json({
      verified: true,
      alreadyProcessed: result.alreadyProcessed,
      reference,
    });
  } catch (error) {
    return sendApiError(res, error, 'Payment verification');
  }
}
