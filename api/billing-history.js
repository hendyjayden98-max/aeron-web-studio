import { getFirebaseAdmin, requireVerifiedUser } from '../server/firebase-admin.js';
import { createBillingHistoryHandler } from '../server/billing-history.js';

export default createBillingHistoryHandler({
  getAdmin: getFirebaseAdmin,
  verifyUser: requireVerifiedUser,
});
