import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { PaymentError } from './payment-core.js';

export function getFirebaseAdmin() {
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!serviceAccountJson) {
    throw new PaymentError(503, 'Firebase server credentials are not configured.');
  }

  let app = getApps()[0];
  if (!app) {
    let serviceAccount;
    try {
      serviceAccount = JSON.parse(serviceAccountJson);
    } catch {
      throw new PaymentError(503, 'Firebase server credentials are invalid.');
    }

    if (
      !serviceAccount ||
      typeof serviceAccount.project_id !== 'string' ||
      typeof serviceAccount.client_email !== 'string' ||
      typeof serviceAccount.private_key !== 'string'
    ) {
      throw new PaymentError(503, 'Firebase server credentials are invalid.');
    }

    app = initializeApp({ credential: cert(serviceAccount) });
  }

  return {
    app,
    auth: getAuth(app),
    db: getFirestore(app),
  };
}

export async function requireVerifiedUser(req, { auth } = {}) {
  const header = req.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    throw new PaymentError(401, 'Authentication required.');
  }

  const token = header.slice(7).trim();
  if (!token) throw new PaymentError(401, 'Authentication required.');

  const tokenAuth = auth || getFirebaseAdmin().auth;
  let decoded;
  try {
    decoded = await tokenAuth.verifyIdToken(token, true);
  } catch {
    throw new PaymentError(401, 'Authentication could not be verified.');
  }

  if (
    !decoded ||
    decoded.email_verified !== true ||
    typeof decoded.uid !== 'string' ||
    !decoded.uid ||
    typeof decoded.email !== 'string' ||
    !decoded.email.trim()
  ) {
    throw new PaymentError(403, 'A verified email address is required.');
  }

  return {
    uid: decoded.uid,
    email: decoded.email.trim(),
  };
}
