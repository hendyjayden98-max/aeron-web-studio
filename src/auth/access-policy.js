const RESET_NOTICE =
  'If an account exists for that email, a password reset link has been sent.';

export function getAuthGateState({ ready, authError, user }) {
  if (!ready) return 'loading';
  if (authError) return 'error';
  if (!user) return 'anonymous';
  if (!user.emailVerified) return 'verification';
  return 'authenticated';
}

export function authErrorMessage(error) {
  const code = error?.code || '';
  const messages = {
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/missing-password': 'Enter your password.',
    'auth/weak-password': 'Use a password of at least 6 characters.',
    'auth/email-already-in-use': 'An account with this email already exists. Log in instead.',
    'auth/invalid-credential': 'Email or password is incorrect.',
    'auth/user-not-found': RESET_NOTICE,
    'auth/wrong-password': 'Email or password is incorrect.',
    'auth/user-disabled': 'This account has been disabled.',
    'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
    'auth/network-request-failed': 'Network error. Check your connection and try again.',
    'auth/invalid-api-key': 'Firebase rejected the web API key. Check the values in .env.',
    'auth/operation-not-allowed': 'Email and password sign-in is not enabled in Firebase Authentication.',
    'auth/unauthorized-domain': 'This site is not listed under Firebase Authentication authorized domains.',
  };
  return messages[code] || 'Something went wrong. Check your details and try again.';
}
