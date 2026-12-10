import { getApps, initializeApp } from 'firebase/app';
import { browserLocalPersistence, getAuth, setPersistence } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

function hasValue(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isFirebaseConfigured() {
  return (
    hasValue(firebaseConfig.apiKey) &&
    hasValue(firebaseConfig.authDomain) &&
    hasValue(firebaseConfig.projectId) &&
    hasValue(firebaseConfig.appId)
  );
}

let authPromise = null;

function ensureFirebaseApp() {
  if (!isFirebaseConfigured()) {
    throw new Error('Firebase web config is missing. Add the VITE_FIREBASE_* values to .env.');
  }

  return getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
}

export function ensureFirestore() {
  return getFirestore(ensureFirebaseApp());
}

export function ensureAuth() {
  if (!isFirebaseConfigured()) {
    return Promise.reject(
      new Error('Firebase web config is missing. Add the VITE_FIREBASE_* values to .env.')
    );
  }

  if (!authPromise) {
    authPromise = (async () => {
      const app = ensureFirebaseApp();
      const auth = getAuth(app);
      await setPersistence(auth, browserLocalPersistence);
      return auth;
    })().catch((error) => {
      authPromise = null;
      throw error;
    });
  }

  return authPromise;
}
