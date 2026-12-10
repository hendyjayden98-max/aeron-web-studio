import {
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { ensureAuth, ensureFirestore } from '../firebase';
import { hasActiveSubscription } from './entitlements';
import { assertVerifiedCustomer } from './customer-access';
import { normalizeSubscriptionData } from './subscription-data';

const COLLECTIONS = ['invoices', 'clients', 'payments', 'expenses'];
const LEGACY_KEYS = {
  invoices: 'paychase-invoices',
  clients: 'paychase-clients',
  payments: 'paychase-payments',
  expenses: 'paychase-expenses',
  settings: 'paychase-settings',
  businessProfile: 'paychase-profile',
  selectedPlan: 'paychase-selected-plan',
};
const IMPORT_MARKER = 'localStorageImportV1';
const LOCAL_IMPORT_OWNER_KEY = 'paychase-local-import-owner';
const BATCH_LIMIT = 400;

function customerRef(db, uid) {
  if (!uid) throw new Error('A signed-in customer UID is required.');
  return doc(db, 'customers', uid);
}

async function requireVerifiedCustomer(uid) {
  const auth = await ensureAuth();
  assertVerifiedCustomer(auth.currentUser, uid);
}

function customerCollection(db, uid, name) {
  return collection(customerRef(db, uid), name);
}

function recordId(record) {
  if (record?.id === undefined || record?.id === null || String(record.id) === '') {
    throw new Error('A customer record is missing its ID and cannot be saved.');
  }
  return String(record.id);
}

function restoreRecord(snapshot) {
  const data = snapshot.data();
  const rawId = data.id ?? snapshot.id;
  const id = /^\d+$/.test(String(rawId)) ? Number(rawId) : rawId;
  return { ...data, id };
}

export function firestoreErrorMessage(error) {
  const messages = {
    'permission-denied':
      'Firestore denied this request. Confirm the database rules allow this signed-in customer to access only their own data.',
    unavailable: 'Firestore is temporarily unavailable. Check your connection and retry.',
    'deadline-exceeded': 'The Firestore request timed out. Check your connection and retry.',
    'network-request-failed': 'Network error. Check your connection and retry.',
    'failed-precondition': 'Firestore is not ready for this request. Check the Firebase Console configuration.',
  };
  if (error?.code) {
    return messages[error.code] || 'Could not save or load your cloud data. Please retry.';
  }
  return error?.message || 'Could not save or load your cloud data. Please retry.';
}

export async function loadCustomerData(uid) {
  await requireVerifiedCustomer(uid);
  const db = ensureFirestore();
  customerRef(db, uid);
  const subscriptionRef = doc(customerRef(db, uid), 'subscriptions', 'current');
  const subscriptionSnapshot = await getDoc(subscriptionRef);
  const subscriptionData = subscriptionSnapshot.exists()
    ? subscriptionSnapshot.data()
    : {};
  const planData = normalizeSubscriptionData(subscriptionData);

  if (!hasActiveSubscription(subscriptionData)) {
    return {
      ...Object.fromEntries(COLLECTIONS.map((name) => [name, []])),
      settings: {},
      businessProfile: {},
      ...planData,
      migrationCompleted: false,
    };
  }

  const collections = Object.fromEntries(
    COLLECTIONS.map((name) => [name, getDocs(customerCollection(db, uid, name))])
  );
  const preferencesRef = doc(customerRef(db, uid), 'settings', 'preferences');
  const profileRef = doc(customerRef(db, uid), 'settings', 'businessProfile');
  const importRef = doc(customerRef(db, uid), 'metadata', IMPORT_MARKER);

  const [results, preferences, businessProfile, importMarker] =
    await Promise.all([
      Promise.all(Object.values(collections)),
      getDoc(preferencesRef),
      getDoc(profileRef),
      getDoc(importRef),
    ]);

  const records = Object.fromEntries(
    COLLECTIONS.map((name, index) => [
      name,
      results[index].docs.map(restoreRecord),
    ])
  );
  return {
    ...records,
    settings: preferences.exists() ? preferences.data() : {},
    businessProfile: businessProfile.exists() ? businessProfile.data() : {},
    ...planData,
    migrationCompleted: importMarker.exists(),
  };
}

function changedRecords(before = [], after = []) {
  const previous = new Map(before.map((record) => [recordId(record), record]));
  const next = new Map(after.map((record) => [recordId(record), record]));
  const writes = [];

  for (const [id, record] of next) {
    if (JSON.stringify(previous.get(id)) !== JSON.stringify(record)) {
      writes.push({ id, record });
    }
  }

  const deletes = [...previous.keys()].filter((id) => !next.has(id));
  return { writes, deletes };
}

export async function saveCustomerChanges(uid, changes) {
  await requireVerifiedCustomer(uid);
  const db = ensureFirestore();
  const root = customerRef(db, uid);
  const hasPremiumChanges =
    Object.keys(changes.collections || {}).length > 0 ||
    Object.keys(changes.documents || {}).length > 0;
  if (hasPremiumChanges) {
    const subscription = await getDoc(doc(root, 'subscriptions', 'current'));
    if (!subscription.exists() || !hasActiveSubscription(subscription.data())) {
      throw new Error('An active paid subscription is required to change dashboard data.');
    }
  }
  const batch = writeBatch(db);
  let operationCount = 0;

  for (const [name, change] of Object.entries(changes.collections || {})) {
    if (!COLLECTIONS.includes(name)) {
      throw new Error(`Unsupported customer data collection: ${name}`);
    }
    const ref = collection(root, name);
    const delta = changedRecords(change.before, change.after);
    for (const { id, record } of delta.writes) {
      batch.set(doc(ref, id), record);
      operationCount += 1;
    }
    for (const id of delta.deletes) {
      batch.delete(doc(ref, id));
      operationCount += 1;
    }
  }

  const documents = {
    settings: doc(root, 'settings', 'preferences'),
    businessProfile: doc(root, 'settings', 'businessProfile'),
  };
  for (const [name, value] of Object.entries(changes.documents || {})) {
    const ref = documents[name];
    if (!ref) throw new Error(`Unsupported customer data document: ${name}`);
    batch.set(ref, value);
    operationCount += 1;
  }

  if (changes.selectedPlan !== undefined) {
    if (!['monthly', 'yearly'].includes(changes.selectedPlan)) {
      throw new Error('Choose a valid subscription plan.');
    }
    batch.set(doc(root, 'subscriptions', 'current'), {
      selectedPlan: changes.selectedPlan,
    }, { merge: true });
    operationCount += 1;
  }

  if (operationCount > BATCH_LIMIT) {
    throw new Error('Too many records changed at once. Save a smaller set and retry.');
  }
  if (operationCount > 0) await batch.commit();
}

function readLegacyValue(key, fallback, expectedType) {
  const raw = localStorage.getItem(key);
  if (raw === null) return { present: false, value: fallback };

  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`Legacy data "${key}" contains invalid JSON. Nothing was imported.`);
  }
  if (expectedType === 'array' && !Array.isArray(value)) {
    throw new Error(`Legacy data "${key}" is not a valid list. Nothing was imported.`);
  }
  if (expectedType === 'object' && (!value || Array.isArray(value) || typeof value !== 'object')) {
    throw new Error(`Legacy data "${key}" is not a valid object. Nothing was imported.`);
  }
  if (expectedType === 'string' && typeof value !== 'string') {
    throw new Error(`Legacy data "${key}" is not a valid value. Nothing was imported.`);
  }
  return { present: true, value };
}

function readLegacyData() {
  const data = {
    invoices: readLegacyValue(LEGACY_KEYS.invoices, [], 'array'),
    clients: readLegacyValue(LEGACY_KEYS.clients, [], 'array'),
    payments: readLegacyValue(LEGACY_KEYS.payments, [], 'array'),
    expenses: readLegacyValue(LEGACY_KEYS.expenses, [], 'array'),
    settings: readLegacyValue(LEGACY_KEYS.settings, {}, 'object'),
    businessProfile: readLegacyValue(LEGACY_KEYS.businessProfile, {}, 'object'),
    selectedPlan: readLegacyValue(LEGACY_KEYS.selectedPlan, 'monthly', 'string'),
  };

  for (const name of COLLECTIONS) {
    for (const record of data[name].value) recordId(record);
  }
  return data;
}

async function writeImportChunks(db, jobs) {
  for (let start = 0; start < jobs.length; start += BATCH_LIMIT) {
    const batch = writeBatch(db);
    for (const job of jobs.slice(start, start + BATCH_LIMIT)) {
      if (job.options) batch.set(job.ref, job.value, job.options);
      else batch.set(job.ref, job.value);
    }
    await batch.commit();
  }
}

export async function importLegacyData(uid) {
  await requireVerifiedCustomer(uid);
  const importOwner = localStorage.getItem(LOCAL_IMPORT_OWNER_KEY);
  if (importOwner && importOwner !== uid) {
    throw new Error('This browser data was already imported into another account. It was not copied.');
  }

  const db = ensureFirestore();
  const root = customerRef(db, uid);
  const currentSubscription = await getDoc(doc(root, 'subscriptions', 'current'));
  if (
    !currentSubscription.exists() ||
    !hasActiveSubscription(currentSubscription.data())
  ) {
    throw new Error('An active paid subscription is required before importing dashboard data.');
  }
  const markerRef = doc(root, 'metadata', IMPORT_MARKER);
  const marker = await getDoc(markerRef);
  if (marker.exists()) {
    localStorage.setItem(LOCAL_IMPORT_OWNER_KEY, uid);
    return { alreadyImported: true };
  }

  const legacy = readLegacyData();
  const existingSnapshots = await Promise.all(
    COLLECTIONS.map((name) => getDocs(collection(root, name)))
  );
  const existingIds = Object.fromEntries(
    COLLECTIONS.map((name, index) => [
      name,
      new Set(existingSnapshots[index].docs.map((snapshot) => snapshot.id)),
    ])
  );
  const jobs = [];

  for (const name of COLLECTIONS) {
    if (!legacy[name].present) continue;
    const uniqueRecords = new Map();
    for (const record of legacy[name].value) uniqueRecords.set(recordId(record), record);
    for (const [id, record] of uniqueRecords) {
      if (!existingIds[name].has(id)) {
        jobs.push({
          ref: doc(collection(root, name), id),
          value: record,
        });
      }
    }
  }

  const preferencesRef = doc(root, 'settings', 'preferences');
  const profileRef = doc(root, 'settings', 'businessProfile');
  const subscriptionRef = doc(root, 'subscriptions', 'current');
  const [preferences, profile, subscription] = await Promise.all([
    getDoc(preferencesRef),
    getDoc(profileRef),
    getDoc(subscriptionRef),
  ]);
  if (legacy.settings.present && !preferences.exists()) {
    jobs.push({ ref: preferencesRef, value: legacy.settings.value });
  }
  if (legacy.businessProfile.present && !profile.exists()) {
    jobs.push({ ref: profileRef, value: legacy.businessProfile.value });
  }

  const selectedPlan = legacy.selectedPlan.value;
  const chosenPlan = ['monthly', 'yearly'].includes(selectedPlan)
    ? selectedPlan
    : 'monthly';
  if (!subscription.exists() && legacy.selectedPlan.present) {
    jobs.push({
      ref: subscriptionRef,
      value: {
        selectedPlan: chosenPlan,
      },
    });
  } else if (
    subscription.exists() &&
    legacy.selectedPlan.present &&
    !subscription.data().selectedPlan
  ) {
    jobs.push({
      ref: subscriptionRef,
      value: { selectedPlan: chosenPlan },
      options: { merge: true },
    });
  }

  await writeImportChunks(db, jobs);
  await setDoc(markerRef, {
    version: 1,
    completedAt: serverTimestamp(),
  });
  localStorage.setItem(LOCAL_IMPORT_OWNER_KEY, uid);
  return { alreadyImported: false, importedRecords: jobs.length };
}
