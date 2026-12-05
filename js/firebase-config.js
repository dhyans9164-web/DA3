/**
 * FoodBridge — Shared Firebase v10 Modular Configuration & Utilities
 *
 * For standalone local development (VS Code Live Server) or Firebase Hosting:
 * Replace the placeholder values in MANUAL_FIREBASE_CONFIG with your Firebase
 * Web App configuration from Firebase Console -> Project Settings -> General.
 *
 * When running inside Google AI Studio with auto-provisioned Firebase,
 * ./firebase-applet-config.json is loaded automatically at runtime.
 */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore,
  doc,
  getDocFromServer,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

// ============================================================================
// 1. Firebase Config (Placeholder values for standalone deployment)
// ============================================================================
const MANUAL_FIREBASE_CONFIG = {
  apiKey: 'REPLACE_WITH_YOUR_FIREBASE_API_KEY',
  authDomain: 'REPLACE_WITH_YOUR_PROJECT_ID.firebaseapp.com',
  projectId: 'REPLACE_WITH_YOUR_PROJECT_ID',
  storageBucket: 'REPLACE_WITH_YOUR_PROJECT_ID.firebasestorage.app',
  messagingSenderId: 'REPLACE_WITH_YOUR_MESSAGING_SENDER_ID',
  appId: 'REPLACE_WITH_YOUR_FIREBASE_APP_ID',
  firestoreDatabaseId: '(default)',
};

async function resolveFirebaseConfig() {
  try {
    const response = await fetch('./firebase-applet-config.json', { cache: 'no-store' });
    if (response.ok) {
      const provisioned = await response.json();
      if (provisioned && provisioned.apiKey && provisioned.projectId) {
        return provisioned;
      }
    }
  } catch {
    // Standalone hosting without firebase-applet-config.json: fall back to MANUAL_FIREBASE_CONFIG
  }
  return MANUAL_FIREBASE_CONFIG;
}

export const firebaseConfig = await resolveFirebaseConfig();
export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// CRITICAL: Connect to the provisioned named Firestore database when present
export const db =
  firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
    : getFirestore(app);

// ============================================================================
// 2. Startup Firestore Connectivity Validation
// ============================================================================
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration: Firestore client is offline.');
    }
  }
}
testConnection();

// ============================================================================
// 3. Structured Firestore Error Handling
// ============================================================================
export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

/**
 * Logs structured Firestore permission/runtime context and throws an Error
 * with a JSON payload matching FirestoreErrorInfo.
 */
export function handleFirestoreError(error, operationType, path) {
  const user = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid ?? null,
      email: user?.email ?? null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId ?? null,
      providerInfo:
        user?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) ?? [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// ============================================================================
// 4. Shared UI Helpers (Toast Notifications, Theme, Sanitization, Labels)
// ============================================================================
export const CATEGORY_LABELS = Object.freeze({
  cooked_meal: 'Cooked Meal',
  bakery: 'Bakery & Bread',
  produce: 'Fresh Produce',
  packaged: 'Packaged Goods',
  other: 'Other Surplus',
});

export const DIET_LABELS = Object.freeze({
  veg: 'Vegetarian',
  non_veg: 'Non-Veg',
  vegan: 'Vegan',
});

export const STATUS_LABELS = Object.freeze({
  available: 'Available',
  pending: 'Pending',
  claimed: 'Claimed',
  confirmed: 'Confirmed',
  picked_up: 'Picked Up',
  completed: 'Completed',
  expired: 'Expired',
  cancelled: 'Cancelled',
});

export const DEFAULT_CATEGORY_IMAGES = Object.freeze({
  cooked_meal: '/src/assets/images/food_cooked_meals_1796455413136.jpg',
  bakery: '/src/assets/images/food_bakery_bread_1796455412159.jpg',
  produce: '/src/assets/images/food_fresh_produce_1796455413775.jpg',
  packaged: '',
  other: '',
});

/**
 * Validates that a user-supplied image URL is safe (only https:// or local /src/assets/).
 */
export function sanitizeImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/src/assets/images/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.href.slice(0, 500);
    }
  } catch {
    return '';
  }
  return '';
}

/**
 * Formats a Firestore Timestamp or Date into a clean relative time label.
 */
export function formatRelativeTime(timestamp) {
  if (!timestamp) return 'Just now';
  const date = typeof timestamp.toDate === 'function' ? timestamp.toDate() : new Date(timestamp);
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

/**
 * Computes human-readable countdown string and urgency flags for an expiry timestamp.
 */
export function getExpiryCountdown(expiresAt) {
  if (!expiresAt) return { label: 'No expiry set', expired: false, urgent: false };
  const date = typeof expiresAt.toDate === 'function' ? expiresAt.toDate() : new Date(expiresAt);
  const diffMs = date.getTime() - Date.now();
  if (diffMs <= 0) {
    return { label: 'Expired', expired: true, urgent: true };
  }
  const totalMinutes = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const seconds = Math.floor((diffMs % 60000) / 1000);

  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return { label: `${days}d ${remHours}h left`, expired: false, urgent: false };
  }
  if (hours > 0) {
    return { label: `${hours}h ${minutes}m left`, expired: false, urgent: hours < 2 };
  }
  return { label: `${minutes}m ${String(seconds).padStart(2, '0')}s left`, expired: false, urgent: true };
}

/**
 * Accessible toast notification helper (no window.alert popups).
 */
export function showToast(title, message = '', variant = 'success') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast toast-${variant}`;
  toast.setAttribute('role', 'status');

  const content = document.createElement('div');
  const titleEl = document.createElement('div');
  titleEl.className = 'toast-title';
  titleEl.textContent = title;
  content.appendChild(titleEl);

  if (message) {
    const bodyEl = document.createElement('div');
    bodyEl.className = 'toast-body';
    bodyEl.textContent = message;
    content.appendChild(bodyEl);
  }

  toast.appendChild(content);
  container.appendChild(toast);

  window.setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(8px)';
    toast.style.transition = 'opacity 180ms ease, transform 180ms ease';
    window.setTimeout(() => toast.remove(), 200);
  }, 4200);
}

/**
 * Initializes Light/Dark theme persistence via CSS variables.
 */
export function initThemeToggle() {
  const saved = window.localStorage.getItem('foodbridge_theme');
  const initial = saved === 'dark' ? 'dark' : 'light';
  applyTheme(initial);

  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      window.localStorage.setItem('foodbridge_theme', next);
    });
  });
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.querySelectorAll('[data-theme-label]').forEach((el) => {
    el.textContent = theme === 'dark' ? 'Light Mode' : 'Dark Mode';
  });
}
