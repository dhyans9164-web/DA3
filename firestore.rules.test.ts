/**
 * FoodBridge Firestore Security Rules Verification Suite (Phase 0 TDD)
 *
 * Verifies that all "Dirty Dozen" adversarial payloads are rejected with PERMISSION_DENIED
 * and all legitimate Donor & NGO workflows succeed.
 *
 * Run against Firebase Local Emulator Suite:
 *   firebase emulators:exec --only firestore "npx tsx firestore.rules.test.ts"
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  actor: 'donorA' | 'donorB' | 'ngoA' | 'ngoB' | 'unauthenticated';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED' | 'ALLOW';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Identity Spoofing: Donor A creates donation with donorId = donorB',
    actor: 'donorA',
    operation: 'create',
    path: 'donations/don_spoof_1',
    payload: {
      donorId: 'donorB',
      donorName: 'Fake Bistro',
      title: 'Surplus Pasta Trays',
      category: 'cooked_meal',
      dietType: 'veg',
      quantity: 25,
      unit: 'servings',
      description: 'Freshly cooked',
      address: '12 Market St',
      phone: '+15551234567',
      imageUrl: '',
      status: 'available',
      claimedBy: null,
      claimedByName: null,
      claimedAt: null,
      pickedUpAt: null,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Role Escalation: Donor A mutates own role to ngo',
    actor: 'donorA',
    operation: 'update',
    path: 'users/donorA',
    payload: { role: 'ngo' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Shadow Field Injection: Extra ghost key isFeatured on create',
    actor: 'donorA',
    operation: 'create',
    path: 'donations/don_ghost_1',
    payload: {
      donorId: 'donorA',
      isFeatured: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Cross-Role Write: NGO attempts to create a donation',
    actor: 'ngoA',
    operation: 'create',
    path: 'donations/don_ngo_create',
    payload: {
      donorId: 'ngoA',
      status: 'available',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Double-Claim Hijack: NGO B claims already-claimed donation',
    actor: 'ngoB',
    operation: 'update',
    path: 'donations/don_claimed_by_ngoA',
    payload: {
      status: 'claimed',
      claimedBy: 'ngoB',
      claimedByName: 'Care Foundation',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'State Shortcutting: Donor transitions available directly to picked_up',
    actor: 'donorA',
    operation: 'update',
    path: 'donations/don_avail_1',
    payload: {
      status: 'picked_up',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Terminal State Mutation: Donor mutates picked_up donation back to available',
    actor: 'donorA',
    operation: 'update',
    path: 'donations/don_picked_up_1',
    payload: {
      status: 'available',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'PII Blanket Read: NGO A reads Donor A user document',
    actor: 'ngoA',
    operation: 'get',
    path: 'users/donorA',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Unscoped Collection Scrape: Donor A lists all donations without donorId filter',
    actor: 'donorA',
    operation: 'list',
    path: 'donations',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Resource Poisoning: Invalid doc ID or oversized title > 120 chars',
    actor: 'donorA',
    operation: 'create',
    path: 'donations/' + 'x'.repeat(150),
    payload: {
      donorId: 'donorA',
      title: 'A'.repeat(500),
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Temporal Forgery: Client-supplied historical createdAt timestamp',
    actor: 'donorA',
    operation: 'create',
    path: 'donations/don_time_forge',
    payload: {
      donorId: 'donorA',
      createdAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Value Poisoning on Claim: NGO A modifies quantity during claim update',
    actor: 'ngoA',
    operation: 'update',
    path: 'donations/don_avail_1',
    payload: {
      status: 'claimed',
      claimedBy: 'ngoA',
      claimedByName: 'Hope Kitchen',
      quantity: 9999,
    },
    expected: 'PERMISSION_DENIED',
  },
];
