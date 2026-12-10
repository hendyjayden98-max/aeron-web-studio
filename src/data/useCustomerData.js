import { useCallback, useEffect, useState } from 'react';
import {
  firestoreErrorMessage,
  importLegacyData,
  loadCustomerData,
  saveCustomerChanges,
} from './firestore';

const EMPTY_ARRAYS = {
  invoices: [],
  clients: [],
  payments: [],
  expenses: [],
};

function toCustomerState(uid, loaded, defaultSettings, defaultBusinessProfile) {
  return {
    uid,
    ...EMPTY_ARRAYS,
    ...loaded,
    settings: { ...defaultSettings, ...loaded.settings },
    businessProfile: { ...defaultBusinessProfile, ...loaded.businessProfile },
  };
}

export default function useCustomerData(user, defaultSettings, defaultBusinessProfile) {
  const uid = user?.uid;
  const [customer, setCustomer] = useState(() => ({
    uid: null,
    ...EMPTY_ARRAYS,
    settings: defaultSettings,
    businessProfile: defaultBusinessProfile,
    selectedPlan: 'monthly',
    subscription: {
      plan: null,
      status: 'inactive',
      startedAt: null,
      expiresAt: null,
      paymentStatus: 'not connected',
    },
    migrationCompleted: false,
  }));
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadState, setLoadState] = useState({
    uid: null,
    attempt: -1,
    pending: true,
    error: '',
  });
  const [businessProfileDraft, setBusinessProfileDraft] = useState(defaultBusinessProfile);
  const [writeError, setWriteError] = useState('');
  const [writeRetry, setWriteRetry] = useState(null);
  const [migrationBusy, setMigrationBusy] = useState(false);
  const [migrationError, setMigrationError] = useState('');
  const [migrationRetry, setMigrationRetry] = useState(null);

  useEffect(() => {
    let active = true;

    loadCustomerData(uid)
      .then((loaded) => {
        if (!active) return;
        const nextCustomer = toCustomerState(uid, loaded, defaultSettings, defaultBusinessProfile);
        setCustomer(nextCustomer);
        setBusinessProfileDraft(nextCustomer.businessProfile);
        setLoadState({ uid, attempt: loadAttempt, pending: false, error: '' });
      })
      .catch((error) => {
        if (!active) return;
        setLoadState({
          uid,
          attempt: loadAttempt,
          pending: false,
          error: firestoreErrorMessage(error),
        });
      });

    return () => {
      active = false;
    };
  }, [uid, loadAttempt, defaultSettings, defaultBusinessProfile]);

  async function saveChanges(changes) {
    if (!uid || customer.uid !== uid) {
      setWriteError('Your customer data is still loading. Please retry after it finishes.');
      return false;
    }

    setWriteError('');
    setWriteRetry(null);
    try {
      await saveCustomerChanges(uid, changes);
      if (changes.documents?.businessProfile) {
        setBusinessProfileDraft(changes.documents.businessProfile);
      }
      setCustomer((current) => {
        const next = { ...current };
        for (const [name, change] of Object.entries(changes.collections || {})) {
          next[name] = change.after;
        }
        for (const [name, value] of Object.entries(changes.documents || {})) {
          if (name === 'settings') next.settings = value;
          if (name === 'businessProfile') next.businessProfile = value;
        }
        if (changes.selectedPlan !== undefined) next.selectedPlan = changes.selectedPlan;
        return next;
      });
      return true;
    } catch (error) {
      const message = firestoreErrorMessage(error);
      setWriteError(message);
      setWriteRetry(() => () => saveChanges(changes));
      return false;
    }
  }

  async function saveCollection(name, after) {
    return saveChanges({
      collections: {
        [name]: {
          before: customer[name],
          after,
        },
      },
    });
  }

  async function saveDocument(name, value) {
    return saveChanges({ documents: { [name]: value } });
  }

  async function saveSelectedPlan(plan) {
    return saveChanges({ selectedPlan: plan });
  }

  async function startImport() {
    if (!uid || customer.uid !== uid || migrationBusy) return false;
    setMigrationBusy(true);
    setMigrationError('');
    setMigrationRetry(null);
    try {
      await importLegacyData(uid);
      const loaded = await loadCustomerData(uid);
      const nextCustomer = toCustomerState(uid, loaded, defaultSettings, defaultBusinessProfile);
      setCustomer(nextCustomer);
      setBusinessProfileDraft(nextCustomer.businessProfile);
      return true;
    } catch (error) {
      const message = firestoreErrorMessage(error);
      setMigrationError(message);
      setMigrationRetry(() => () => startImport());
      return false;
    } finally {
      setMigrationBusy(false);
    }
  }

  const retryLoad = useCallback(() => {
    setLoadAttempt((attempt) => attempt + 1);
  }, []);

  return {
    customer,
    businessProfileDraft,
    setBusinessProfileDraft,
    loading:
      loadState.pending ||
      loadState.uid !== uid ||
      loadState.attempt !== loadAttempt,
    loadError:
      loadState.uid === uid && loadState.attempt === loadAttempt
        ? loadState.error
        : '',
    retryLoad,
    writeError,
    retryWrite: writeRetry,
    clearWriteError: () => {
      setWriteError('');
      setWriteRetry(null);
    },
    saveChanges,
    saveCollection,
    saveDocument,
    saveSelectedPlan,
    migrationBusy,
    migrationError,
    migrationRetry,
    startImport,
  };
}
