/**
 * FoodBridge — Optional Sample Data Seeder (Manual Developer Utility)
 *
 * Run from the browser console while signed in as a verified Donor account
 * to seed 3 realistic sample surplus postings for testing the NGO Live Feed:
 *
 *   import('/js/seed.js').then((m) => m.seedSampleDonations());
 */

import {
  collection,
  addDoc,
  Timestamp,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { auth, db, DEFAULT_CATEGORY_IMAGES } from './firebase-config.js';
import { fetchUserProfile, incrementGlobalStats } from './auth.js';

export const SAMPLE_DONATIONS_TEMPLATE = [
  {
    title: 'Vegetarian Lentil & Rice Grain Bowls',
    category: 'cooked_meal',
    dietType: 'veg',
    quantity: 35,
    unit: 'servings',
    description:
      'Freshly cooked for lunch catering, sealed in compostable food-grade bowls. Ready at the main service desk.',
    hoursUntilExpiry: 4,
    imageUrl: DEFAULT_CATEGORY_IMAGES.cooked_meal,
  },
  {
    title: 'Artisanal Sourdough & Multigrain Loaves',
    category: 'bakery',
    dietType: 'vegan',
    quantity: 14,
    unit: 'kg',
    description:
      'Unsold morning bake packed in clean bakery crates. Ideal for community breakfasts or shelter pantries.',
    hoursUntilExpiry: 10,
    imageUrl: DEFAULT_CATEGORY_IMAGES.bakery,
  },
  {
    title: 'Seasonal Farm Produce Crates',
    category: 'produce',
    dietType: 'vegan',
    quantity: 22,
    unit: 'kg',
    description:
      'Heirloom tomatoes, leafy greens, carrots, bell peppers, and citrus sorted into four wooden harvest crates.',
    hoursUntilExpiry: 18,
    imageUrl: DEFAULT_CATEGORY_IMAGES.produce,
  },
];

export async function seedSampleDonations() {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Sign in as a verified Donor account before running seedSampleDonations().');
  }
  const profile = await fetchUserProfile(user.uid);
  if (!profile || profile.role !== 'donor') {
    throw new Error('Current account must have role === "donor".');
  }

  for (const item of SAMPLE_DONATIONS_TEMPLATE) {
    await addDoc(collection(db, 'donations'), {
      donorId: user.uid,
      donorName: (profile.orgName || profile.name).slice(0, 120),
      title: item.title,
      category: item.category,
      dietType: item.dietType,
      quantity: item.quantity,
      unit: item.unit,
      description: item.description,
      address: profile.address || profile.city,
      expiresAt: Timestamp.fromDate(new Date(Date.now() + item.hoursUntilExpiry * 3600 * 1000)),
      phone: profile.phone,
      imageUrl: item.imageUrl,
      status: 'available',
      claimedBy: null,
      claimedByName: null,
      claimedAt: null,
      pickedUpAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  await incrementGlobalStats({ donationsPosted: SAMPLE_DONATIONS_TEMPLATE.length });
  return `Seeded ${SAMPLE_DONATIONS_TEMPLATE.length} sample donations.`;
}
