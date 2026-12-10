import { useEffect, useMemo, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import { ensureAuth, isFirebaseConfigured } from '../firebase';
import { applyAppearance, readSavedAppearance } from '../data/appearance.js';
import { AuthContext } from './AuthContext.js';

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const [authError, setAuthError] = useState(null);
  const [authAttempt, setAuthAttempt] = useState(0);
  const [userRevision, setUserRevision] = useState(0);
  const configured = isFirebaseConfigured();

  useEffect(() => {
    const savedTheme = readSavedAppearance();
    if (savedTheme) applyAppearance(savedTheme, document.documentElement);
  }, []);

  useEffect(() => {
    let unsubscribe = () => {};
    let active = true;

    if (!configured) {
      return undefined;
    }

    ensureAuth()
      .then((auth) => {
        if (!active) return;
        unsubscribe = onAuthStateChanged(
          auth,
          (nextUser) => {
            if (!active) return;
            setUser(nextUser);
            setAuthError(null);
            setReady(true);
          },
          (error) => {
            if (!active) return;
            setAuthError(error);
            setReady(true);
          }
        );
      })
      .catch((error) => {
        if (!active) return;
        setUser(null);
        setAuthError(error);
        setReady(true);
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [configured, authAttempt]);

  const value = useMemo(
    () => ({
      user,
      ready: ready || !configured,
      authError,
      configured,
      retryAuth() {
        setReady(false);
        setAuthError(null);
        setAuthAttempt((attempt) => attempt + 1);
      },
      async register(email, password) {
        const auth = await ensureAuth();
        const credential = await createUserWithEmailAndPassword(auth, email, password);
        await sendEmailVerification(credential.user);
        return credential.user;
      },
      async login(email, password) {
        const auth = await ensureAuth();
        const credential = await signInWithEmailAndPassword(auth, email, password);
        return credential.user;
      },
      async logout() {
        const auth = await ensureAuth();
        await signOut(auth);
      },
      async resetPassword(email) {
        const auth = await ensureAuth();
        await sendPasswordResetEmail(auth, email);
      },
      async resendVerificationEmail() {
        if (!user) throw new Error('Sign in before requesting email verification.');
        await sendEmailVerification(user);
      },
      async refreshUser() {
        if (!user) return;
        await reload(user);
        await user.getIdToken(true);
        setUserRevision((revision) => revision + 1);
      },
      userRevision,
    }),
    [user, ready, authError, configured, userRevision]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
