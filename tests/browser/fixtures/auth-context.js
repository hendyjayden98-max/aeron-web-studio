const syntheticUser = Object.freeze({
  uid: 'synthetic-dashboard-customer',
  email: 'dashboard-test@example.invalid',
  emailVerified: true,
  getIdToken: async () => 'synthetic-browser-test-token',
});

export function useAuth() {
  return {
    user: syntheticUser,
    logout: async () => {},
  };
}
