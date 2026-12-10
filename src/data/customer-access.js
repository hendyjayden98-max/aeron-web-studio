export function assertVerifiedCustomer(user, uid) {
  if (!user || user.uid !== uid) {
    throw new Error('The active Firebase account does not match this customer data.');
  }
  if (!user.emailVerified) {
    throw new Error('Verify your email before accessing customer data.');
  }
}
