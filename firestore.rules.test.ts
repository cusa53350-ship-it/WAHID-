/**
 * Security rules specification test cases for Wingo Control & Member Portal.
 * Verifies that all 12 Dirty Dozen adversarial payloads are rejected by firestore.rules.
 */
export const DIRTY_DOZEN_CASES = [
  { id: 1, target: '/accessKeys', op: 'list', actor: 'anon', expected: 'PERMISSION_DENIED' },
  { id: 2, target: '/accessKeys/WN-FAKE-1234', op: 'create', actor: 'anon', expected: 'PERMISSION_DENIED' },
  { id: 3, target: '/adminConfig/override', op: 'get', actor: 'member', expected: 'PERMISSION_DENIED' },
  { id: 4, target: '/liveState/current', op: 'update', actor: 'member', expected: 'PERMISSION_DENIED' },
  { id: 5, target: '/accessKeys/WN-SPOOF-9999', op: 'create', actor: 'unverified_admin_email', expected: 'PERMISSION_DENIED' },
  { id: 6, target: '/accessKeys/WN-SHADOW-1111', op: 'create', actor: 'admin', payload: { isSuperAdmin: true }, expected: 'PERMISSION_DENIED' },
  { id: 7, target: '/accessKeys/WN-TIME-2222', op: 'create', actor: 'admin', payload: { createdAt: '2020-01-01T00:00:00Z' }, expected: 'PERMISSION_DENIED' },
  { id: 8, target: '/accessKeys/WN-MUTATE-3333', op: 'update', actor: 'admin', payload: { keyCode: 'CHANGED' }, expected: 'PERMISSION_DENIED' },
  { id: 9, target: '/accessKeys/invalid$id', op: 'create', actor: 'admin', expected: 'PERMISSION_DENIED' },
  { id: 10, target: '/liveState/current', op: 'update', actor: 'admin', payload: { nextNum: 99 }, expected: 'PERMISSION_DENIED' },
  { id: 11, target: '/rounds/202609200101', op: 'delete', actor: 'anon', expected: 'PERMISSION_DENIED' },
  { id: 12, target: '/admins/attacker_uid', op: 'create', actor: 'member', expected: 'PERMISSION_DENIED' }
];
