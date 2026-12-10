import { useState } from 'react';
import { useAuth } from './AuthContext.js';
import { authErrorMessage, getAuthGateState } from './access-policy.js';

export default function AuthGate({ children }) {
  const { user, ready, authError, configured, retryAuth } = useAuth();
  const gateState = getAuthGateState({ user, ready, authError });

  if (gateState === 'loading') {
    return (
      <AuthShell>
        <p className="auth-status">Checking your session…</p>
      </AuthShell>
    );
  }

  if (gateState === 'error') {
    return (
      <AuthShell>
        <h2>Could not check your session</h2>
        <p className="auth-error">
          {authErrorMessage(authError)}
        </p>
        <button className="add-button auth-action" type="button" onClick={retryAuth}>
          Retry
        </button>
      </AuthShell>
    );
  }

  if (gateState === 'anonymous') {
    return <AuthScreen configured={configured} />;
  }

  if (gateState === 'verification') {
    return <VerificationScreen />;
  }

  return children;
}

function AuthShell({ children }) {
  return (
    <div className="auth-screen">
      <section className="auth-card">
        <p className="auth-brand">PayChase</p>
        <p className="tagline">Business Management</p>
        {children}
      </section>
    </div>
  );
}

function AuthScreen({ configured }) {
  const { login, register, resetPassword } = useAuth();
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);

  function switchMode(nextMode) {
    setMode(nextMode);
    setError('');
    setNotice('');
    setPassword('');
    setConfirmPassword('');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setNotice('');

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }

    if (mode !== 'reset' && password.length < 6) {
      setError('Use a password of at least 6 characters.');
      return;
    }

    if (mode === 'register' && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    if (!configured) {
      setError('Add your Firebase web config to .env, then restart the dev server.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(trimmedEmail, password);
      } else if (mode === 'register') {
        await register(trimmedEmail, password);
      } else {
        await resetPassword(trimmedEmail);
        setPassword('');
        setNotice(RESET_NOTICE);
      }
    } catch (caught) {
      if (mode === 'reset' && caught?.code === 'auth/user-not-found') {
        setNotice(RESET_NOTICE);
      } else {
        setError(authErrorMessage(caught));
      }
    } finally {
      setSubmitting(false);
    }
  }

  const title =
    mode === 'register' ? 'Create your account' : mode === 'reset' ? 'Reset your password' : 'Log in';

  const submitLabel =
    mode === 'register' ? 'Create account' : mode === 'reset' ? 'Send reset link' : 'Log in';

  return (
    <AuthShell>
      <h2>{title}</h2>
      <p className="auth-copy">
        {mode === 'reset'
          ? 'We will email you a link to choose a new password.'
          : 'Sign in to open your PayChase dashboard.'}
      </p>

      {mode === 'register' && (
        <p className="auth-policy-notice">
          Before you create an account, review the{' '}
          <a href="/legal/terms.html">Terms and Conditions</a> and{' '}
          <a href="/legal/privacy.html">Privacy Policy</a>. Creating an account
          does not start a paid subscription; Terms acknowledgement is requested
          separately at checkout.
        </p>
      )}

      {!configured && (
        <p className="auth-banner">
          Firebase is not configured yet. Add the web app values to .env, then restart the app.
        </p>
      )}

      <form className="auth-form" onSubmit={handleSubmit}>
        <label htmlFor="auth-email">Email</label>
        <input
          id="auth-email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />

        {mode !== 'reset' && (
          <>
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              minLength={6}
              required
            />
          </>
        )}

        {mode === 'register' && (
          <>
            <label htmlFor="auth-confirm">Confirm password</label>
            <input
              id="auth-confirm"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              minLength={6}
              required
            />
          </>
        )}

        {error && <p className="auth-error">{error}</p>}
        {notice && <p className="auth-notice">{notice}</p>}

        <button className="add-button" type="submit" disabled={submitting}>
          {submitting ? 'Please wait…' : submitLabel}
        </button>
      </form>

      <div className="auth-links">
        {mode !== 'login' && (
          <button type="button" onClick={() => switchMode('login')}>
            Back to log in
          </button>
        )}
        {mode !== 'register' && (
          <button type="button" onClick={() => switchMode('register')}>
            Create an account
          </button>
        )}
        {mode !== 'reset' && (
          <button type="button" onClick={() => switchMode('reset')}>
            Forgot password
          </button>
        )}
      </div>
    </AuthShell>
  );
}

function VerificationScreen() {
  const { user, refreshUser, resendVerificationEmail, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function handleResend() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await resendVerificationEmail();
      setNotice('Verification email sent. Check your inbox and spam folder.');
    } catch (caught) {
      setError(authErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function handleRefresh() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await refreshUser();
      if (!user.emailVerified) {
        setNotice('Your email is not verified yet. Open the link in your inbox, then try again.');
      }
    } catch (caught) {
      setError(authErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    setBusy(true);
    setError('');
    try {
      await logout();
    } catch (caught) {
      setError(authErrorMessage(caught));
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      <h2>Verify your email</h2>
      <p className="auth-copy">
        Verify {user.email} before opening your PayChase dashboard.
      </p>
      {error && <p className="auth-error">{error}</p>}
      {notice && <p className="auth-notice">{notice}</p>}
      <div className="auth-actions">
        <button className="add-button" type="button" onClick={handleRefresh} disabled={busy}>
          I have verified my email
        </button>
        <button className="cancel-button" type="button" onClick={handleResend} disabled={busy}>
          Resend verification email
        </button>
        <button className="logout-button" type="button" onClick={handleLogout} disabled={busy}>
          Log out
        </button>
      </div>
    </AuthShell>
  );
}
