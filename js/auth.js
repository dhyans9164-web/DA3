/**
 * FoodBridge — Authentication, Role-Based Routing & Landing Page Controller
 *
 * Handles:
 * - Email/Password Sign Up, Login, Forgot Password, and Email Verification
 * - One-click Google Sign-In with first-time Donor/NGO profile onboarding
 * - Firestore profile storage at users/{uid}
 * - Role-based routing (donor -> donor.html, ngo -> ngo.html) & route guards
 * - Live Impact Counter on index.html via onSnapshot(doc(db, 'stats', 'global'))
 */

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  doc,
  getDoc,
  setDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import {
  auth,
  db,
  OperationType,
  handleFirestoreError,
  showToast,
  initThemeToggle,
} from './firebase-config.js';
import { submitPickupBooking } from './supabase-client.js';

const PENDING_PROFILE_KEY = 'foodbridge_pending_profile';
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// ============================================================================
// 1. Firestore Profile & Stats Helpers
// ============================================================================

/**
 * Fetches users/{uid} from Firestore. Returns null if not yet created.
 */
export async function fetchUserProfile(uid) {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Saves a validated user profile matching firebase-blueprint.json and firestore.rules.
 */
async function saveUserProfile(user, profileInput) {
  const path = `users/${user.uid}`;
  const cleanName = String(profileInput.name || user.displayName || 'FoodBridge Member').trim().slice(0, 100);
  const cleanPhone = String(profileInput.phone || '').trim().slice(0, 24);
  const cleanCity = String(profileInput.city || '').trim().slice(0, 100);
  const cleanAddress = String(profileInput.address || cleanCity).trim().slice(0, 240);
  const cleanRole = profileInput.role === 'ngo' ? 'ngo' : 'donor';
  const cleanOrgName = String(profileInput.orgName || '').trim().slice(0, 120);
  const cleanOrgType = cleanRole === 'donor' ? String(profileInput.orgType || 'Restaurant').trim().slice(0, 60) : '';
  const cleanRegNo = cleanRole === 'ngo' ? String(profileInput.regNo || '').trim().slice(0, 80) : '';

  const payload = {
    uid: user.uid,
    name: cleanName.length >= 2 ? cleanName : 'FoodBridge Member',
    email: user.email,
    phone: cleanPhone,
    city: cleanCity,
    address: cleanAddress.length >= 3 ? cleanAddress : cleanCity,
    role: cleanRole,
    orgName: cleanOrgName,
    orgType: cleanOrgType,
    regNo: cleanRegNo,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'users', user.uid), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  if (cleanRole === 'ngo') {
    await incrementGlobalStats({ activeNgos: 1 });
  }

  return payload;
}

/**
 * Atomically updates /stats/global with bounded deltas via Firestore transaction.
 */
export async function incrementGlobalStats({
  mealsSaved = 0,
  donationsPosted = 0,
  activeNgos = 0,
  kgRescued = 0,
}) {
  const statsRef = doc(db, 'stats', 'global');
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(statsRef);
      if (!snap.exists()) {
        tx.set(statsRef, {
          mealsSaved: Math.max(0, Math.round(mealsSaved)),
          donationsPosted: Math.max(0, Math.round(donationsPosted)),
          activeNgos: Math.max(0, Math.round(activeNgos)),
          kgRescued: Math.max(0, Number(kgRescued.toFixed(1))),
          updatedAt: serverTimestamp(),
        });
      } else {
        const cur = snap.data();
        tx.update(statsRef, {
          mealsSaved: Math.round((cur.mealsSaved || 0) + Math.max(0, mealsSaved)),
          donationsPosted: Math.round((cur.donationsPosted || 0) + Math.max(0, donationsPosted)),
          activeNgos: Math.round((cur.activeNgos || 0) + Math.max(0, activeNgos)),
          kgRescued: Number(((cur.kgRescued || 0) + Math.max(0, kgRescued)).toFixed(1)),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    // Non-fatal if stats update fails due to transient contention; log structured details
    console.warn('Global stats update skipped:', error?.message || error);
  }
}

/**
 * Routes an authenticated user to their role-specific dashboard.
 */
export function redirectByRole(role) {
  if (role === 'donor') {
    window.location.replace('./donor.html');
  } else if (role === 'ngo') {
    window.location.replace('./ngo.html');
  } else {
    window.location.replace('./index.html');
  }
}

/**
 * Signs out the current user and returns to index.html.
 */
export async function logoutUser() {
  try {
    window.sessionStorage.removeItem(PENDING_PROFILE_KEY);
    await signOut(auth);
    window.location.replace('./index.html');
  } catch (error) {
    showToast('Sign out failed', friendlyAuthError(error), 'error');
  }
}

/**
 * Attaches logout click handlers on any page containing [data-logout-btn].
 */
export function bindLogoutButtons() {
  document.querySelectorAll('[data-logout-btn]').forEach((btn) => {
    btn.addEventListener('click', () => logoutUser());
  });
}

/**
 * Route guard for donor.html and ngo.html.
 * Redirects unauthenticated or unverified users to index.html,
 * and redirects wrong-role users to their own dashboard.
 */
export function guardRoute(expectedRole) {
  return new Promise((resolve) => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      unsubscribe();
      if (!user || !user.emailVerified) {
        window.location.replace('./index.html');
        return;
      }

      try {
        const profile = await fetchUserProfile(user.uid);
        if (!profile) {
          window.location.replace('./index.html');
          return;
        }
        if (profile.role !== expectedRole) {
          redirectByRole(profile.role);
          return;
        }
        resolve({ user, profile });
      } catch (error) {
        console.error('Route guard error:', error);
        window.location.replace('./index.html');
      }
    });
  });
}

// ============================================================================
// 2. Friendly Firebase Auth Error Messages
// ============================================================================
function friendlyAuthError(error) {
  const code = error?.code || '';
  switch (code) {
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try logging in instead.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Invalid email or password. Please check your credentials and try again.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a minute and try again.';
    case 'auth/popup-closed-by-user':
      return 'Google sign-in window was closed before completing.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not yet enabled in Firebase Console. Use "Continue with Google" or enable Email/Password under Authentication -> Sign-in method.';
    case 'auth/network-request-failed':
      return 'Network connection error. Please check your internet connection.';
    default:
      return error?.message || 'Authentication failed. Please try again.';
  }
}

// ============================================================================
// 3. Landing Page Controller (index.html only)
// ============================================================================
function initLandingPage() {
  const isLanding = document.body?.dataset?.page === 'landing';
  if (!isLanding) return;

  initThemeToggle();
  initNavbarAndFaq();
  initLiveImpactCounter();
  initAuthModal();
  initPickupBookingForm();
}

/**
 * Wires the public "Pickup Booking Form" on index.html to save directly to Supabase.
 */
function initPickupBookingForm() {
  const form = document.getElementById('pickup-booking-form');
  const alertBox = document.getElementById('booking-form-alert');
  const dtInput = document.getElementById('booking-datetime');
  if (!form || !alertBox) return;

  const setDefaultBookingTime = () => {
    if (!dtInput) return;
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const localIso = new Date(future.getTime() - future.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    dtInput.value = localIso;
  };
  setDefaultBookingTime();

  const showBookingAlert = (msg, type = 'error') => {
    alertBox.textContent = msg;
    alertBox.className = `form-alert show ${type}`;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertBox.className = 'form-alert';

    const fd = new FormData(form);
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Saving booking...';

    try {
      const saved = await submitPickupBooking({
        full_name: fd.get('full_name'),
        email: fd.get('email'),
        phone: fd.get('phone'),
        organization: fd.get('organization'),
        role: fd.get('role'),
        food_type: fd.get('food_type'),
        estimated_servings: fd.get('estimated_servings'),
        pickup_address: fd.get('pickup_address'),
        pickup_datetime: fd.get('pickup_datetime'),
        notes: fd.get('notes'),
      });

      form.reset();
      setDefaultBookingTime();
      showBookingAlert(
        `Pickup booking confirmed for ${saved.organization} (${saved.estimated_servings} servings). Your entry has been saved.`,
        'success'
      );
      showToast('Booking saved', 'Your pickup booking was recorded successfully.', 'success');
    } catch (error) {
      showBookingAlert(error?.message || 'Could not submit booking. Please check your entries.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Submit Pickup Booking';
    }
  });
}

function initNavbarAndFaq() {
  // Mobile menu toggle
  const menuBtn = document.getElementById('mobile-menu-btn');
  const drawer = document.getElementById('mobile-drawer');
  if (menuBtn && drawer) {
    menuBtn.addEventListener('click', () => {
      const open = drawer.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', String(open));
    });
    drawer.querySelectorAll('a, button').forEach((item) => {
      item.addEventListener('click', () => {
        drawer.classList.remove('open');
        menuBtn.setAttribute('aria-expanded', 'false');
      });
    });
  }

  // FAQ accordion
  document.querySelectorAll('.faq-trigger').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const item = trigger.closest('.faq-item');
      if (!item) return;
      const isOpen = item.getAttribute('data-open') === 'true';
      item.setAttribute('data-open', String(!isOpen));
      trigger.setAttribute('aria-expanded', String(!isOpen));
    });
  });

  // Update navbar CTA if already signed in
  onAuthStateChanged(auth, async (user) => {
    const navActionBtn = document.getElementById('nav-auth-btn');
    const mobileAuthBtn = document.getElementById('mobile-auth-btn');
    if (user && user.emailVerified) {
      try {
        const profile = await fetchUserProfile(user.uid);
        if (profile) {
          const label = profile.role === 'donor' ? 'Donor Dashboard' : 'NGO Live Feed';
          [navActionBtn, mobileAuthBtn].forEach((btn) => {
            if (!btn) return;
            btn.textContent = label;
            btn.dataset.dashboardRole = profile.role;
          });
        }
      } catch {
        // Keep default Login / Sign Up label
      }
    }
  });
}

/**
 * Subscribes in real time to /stats/global and animates numbers cleanly.
 */
function initLiveImpactCounter() {
  const counters = {
    mealsSaved: document.getElementById('stat-meals-saved'),
    donationsPosted: document.getElementById('stat-donations-posted'),
    activeNgos: document.getElementById('stat-active-ngos'),
    kgRescued: document.getElementById('stat-kg-rescued'),
  };

  if (!counters.mealsSaved) return;

  const currentValues = {
    mealsSaved: 0,
    donationsPosted: 0,
    activeNgos: 0,
    kgRescued: 0,
  };

  const animateValue = (el, from, to, decimals = 0) => {
    if (!el) return;
    const duration = 650;
    const start = performance.now();
    const step = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const val = from + (to - from) * eased;
      el.textContent =
        decimals > 0
          ? val.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
          : Math.round(val).toLocaleString();
      if (progress < 1) {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  };

  const statsRef = doc(db, 'stats', 'global');
  onSnapshot(
    statsRef,
    (snap) => {
      const data = snap.exists()
        ? snap.data()
        : { mealsSaved: 0, donationsPosted: 0, activeNgos: 0, kgRescued: 0 };

      const next = {
        mealsSaved: Number(data.mealsSaved || 0),
        donationsPosted: Number(data.donationsPosted || 0),
        activeNgos: Number(data.activeNgos || 0),
        kgRescued: Number(data.kgRescued || 0),
      };

      animateValue(counters.mealsSaved, currentValues.mealsSaved, next.mealsSaved, 0);
      animateValue(counters.donationsPosted, currentValues.donationsPosted, next.donationsPosted, 0);
      animateValue(counters.activeNgos, currentValues.activeNgos, next.activeNgos, 0);
      animateValue(counters.kgRescued, currentValues.kgRescued, next.kgRescued, 1);

      Object.assign(currentValues, next);
    },
    (error) => {
      console.warn('Live impact listener error:', error?.message || error);
    }
  );
}

/**
 * Wires Login / Sign Up / Forgot Password / Google Onboarding / Email Verification modal.
 */
function initAuthModal() {
  const backdrop = document.getElementById('auth-modal');
  if (!backdrop) return;

  const closeBtn = document.getElementById('auth-modal-close');
  const tabLogin = document.getElementById('tab-login');
  const tabSignup = document.getElementById('tab-signup');
  const authTabsWrap = document.getElementById('auth-tabs-wrap');

  const panelLogin = document.getElementById('panel-login');
  const panelSignup = document.getElementById('panel-signup');
  const panelVerify = document.getElementById('panel-verify');
  const panelComplete = document.getElementById('panel-complete-profile');

  const modalTitle = document.getElementById('auth-modal-title');
  const modalSubtitle = document.getElementById('auth-modal-subtitle');
  const alertBox = document.getElementById('auth-alert');

  const loginForm = document.getElementById('login-form');
  const signupForm = document.getElementById('signup-form');
  const completeForm = document.getElementById('complete-profile-form');
  const forgotBtn = document.getElementById('forgot-password-btn');
  const googleBtns = document.querySelectorAll('[data-google-auth]');

  const resendVerifyBtn = document.getElementById('resend-verify-btn');
  const checkVerifyBtn = document.getElementById('check-verify-btn');
  const verifySignoutBtn = document.getElementById('verify-signout-btn');
  const verifyEmailLabel = document.getElementById('verify-email-address');

  const showAlert = (msg, type = 'error') => {
    alertBox.textContent = msg;
    alertBox.className = `form-alert show ${type}`;
  };

  const clearAlert = () => {
    alertBox.textContent = '';
    alertBox.className = 'form-alert';
  };

  const setView = (view, preselectRole = null) => {
    clearAlert();
    panelLogin.classList.toggle('hidden', view !== 'login');
    panelSignup.classList.toggle('hidden', view !== 'signup');
    panelVerify.classList.toggle('hidden', view !== 'verify');
    panelComplete.classList.toggle('hidden', view !== 'complete');

    const showTabs = view === 'login' || view === 'signup';
    authTabsWrap.classList.toggle('hidden', !showTabs);

    tabLogin.classList.toggle('active', view === 'login');
    tabSignup.classList.toggle('active', view === 'signup');
    tabLogin.setAttribute('aria-selected', String(view === 'login'));
    tabSignup.setAttribute('aria-selected', String(view === 'signup'));

    if (view === 'login') {
      modalTitle.textContent = 'Welcome back';
      modalSubtitle.textContent = 'Sign in to access your FoodBridge dashboard.';
    } else if (view === 'signup') {
      modalTitle.textContent = 'Create your account';
      modalSubtitle.textContent = 'Join local donors and NGOs rescuing surplus food in real time.';
      if (preselectRole) {
        selectRoleInForm(signupForm, preselectRole);
      }
    } else if (view === 'verify') {
      modalTitle.textContent = 'Verify your email';
      modalSubtitle.textContent = 'One quick step to activate secure posting and pickup claims.';
    } else if (view === 'complete') {
      modalTitle.textContent = 'Complete your profile';
      modalSubtitle.textContent = 'Choose your role so we can open the right dashboard for you.';
      if (preselectRole) {
        selectRoleInForm(completeForm, preselectRole);
      }
    }
  };

  const openModal = (initialView = 'login', role = null) => {
    setView(initialView, role);
    backdrop.classList.add('open');
    backdrop.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  };

  const closeModal = () => {
    backdrop.classList.remove('open');
    backdrop.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    clearAlert();
  };

  // Bind Role Radio Toggles inside both signupForm and completeForm
  const bindRoleToggle = (form) => {
    if (!form) return;
    const options = form.querySelectorAll('.role-option');
    const donorExtra = form.querySelector('[data-role-extra="donor"]');
    const ngoExtra = form.querySelector('[data-role-extra="ngo"]');

    const sync = (role) => {
      options.forEach((opt) => {
        const radio = opt.querySelector('input[type="radio"]');
        const active = radio?.value === role;
        opt.classList.toggle('selected', active);
        if (radio && active) radio.checked = true;
      });
      if (donorExtra) donorExtra.classList.toggle('hidden', role !== 'donor');
      if (ngoExtra) ngoExtra.classList.toggle('hidden', role !== 'ngo');
    };

    options.forEach((opt) => {
      opt.addEventListener('click', () => {
        const radio = opt.querySelector('input[type="radio"]');
        if (radio) sync(radio.value);
      });
    });

    sync('donor');
  };

  const selectRoleInForm = (form, role) => {
    if (!form) return;
    const radio = form.querySelector(`input[name="role"][value="${role}"]`);
    if (radio) {
      radio.checked = true;
      radio.closest('.role-option')?.click();
    }
  };

  bindRoleToggle(signupForm);
  bindRoleToggle(completeForm);

  // Trigger buttons across landing page
  document.querySelectorAll('[data-open-auth]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.dashboardRole) {
        redirectByRole(btn.dataset.dashboardRole);
        return;
      }
      const mode = btn.getAttribute('data-open-auth') || 'login';
      const role = btn.getAttribute('data-default-role') || null;
      openModal(mode, role);
    });
  });

  tabLogin?.addEventListener('click', () => setView('login'));
  tabSignup?.addEventListener('click', () => setView('signup'));
  closeBtn?.addEventListener('click', closeModal);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && backdrop.classList.contains('open')) closeModal();
  });

  // Helper: route user after verified sign-in
  const finishAuthenticatedUser = async (user, preferredRole = null) => {
    if (!user.emailVerified) {
      if (verifyEmailLabel) verifyEmailLabel.textContent = user.email || '';
      setView('verify');
      return;
    }

    const existing = await fetchUserProfile(user.uid);
    if (existing) {
      redirectByRole(existing.role);
      return;
    }

    // Check if there's a pending Email/Password signup draft saved before verification
    const rawDraft = window.sessionStorage.getItem(PENDING_PROFILE_KEY);
    if (rawDraft) {
      try {
        const draft = JSON.parse(rawDraft);
        await saveUserProfile(user, draft);
        window.sessionStorage.removeItem(PENDING_PROFILE_KEY);
        redirectByRole(draft.role);
        return;
      } catch (err) {
        console.error('Failed saving pending profile:', err);
      }
    }

    // Otherwise open 1-step profile completion (e.g. first-time Google Sign-In)
    const nameInput = completeForm.querySelector('input[name="name"]');
    if (nameInput && user.displayName && !nameInput.value) {
      nameInput.value = user.displayName;
    }
    setView('complete', preferredRole || 'donor');
  };

  // 1. Login Form Submit
  loginForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();
    const formData = new FormData(loginForm);
    const email = String(formData.get('email') || '').trim();
    const password = String(formData.get('password') || '');

    if (!email || !password) {
      showAlert('Please enter both your email and password.');
      return;
    }

    const submitBtn = loginForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Signing in...';

    try {
      const cred = await signInWithEmailAndPassword(auth, email, password);
      await finishAuthenticatedUser(cred.user);
    } catch (error) {
      showAlert(friendlyAuthError(error));
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Sign In';
    }
  });

  // 2. Forgot Password
  forgotBtn?.addEventListener('click', async () => {
    clearAlert();
    const emailInput = loginForm.querySelector('input[name="email"]');
    const email = String(emailInput?.value || '').trim();
    if (!email) {
      showAlert('Enter your email address in the Email field first, then click Forgot password.', 'info');
      emailInput?.focus();
      return;
    }
    try {
      await sendPasswordResetEmail(auth, email);
      showAlert(`Password reset email sent to ${email}. Check your inbox and spam folder.`, 'success');
    } catch (error) {
      showAlert(friendlyAuthError(error));
    }
  });

  // 3. Sign Up Form Submit
  signupForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();
    const fd = new FormData(signupForm);
    const role = String(fd.get('role') || 'donor');
    const name = String(fd.get('name') || '').trim();
    const email = String(fd.get('email') || '').trim();
    const password = String(fd.get('password') || '');
    const phone = String(fd.get('phone') || '').trim();
    const city = String(fd.get('city') || '').trim();
    const address = String(fd.get('address') || '').trim();
    const orgName = String(fd.get('orgName') || '').trim();
    const orgType = String(fd.get('orgType') || 'Restaurant').trim();
    const regNo = String(fd.get('regNo') || '').trim();

    if (name.length < 2) return showAlert('Please enter your full name (at least 2 characters).');
    if (!email.includes('@')) return showAlert('Please enter a valid email address.');
    if (password.length < 6) return showAlert('Password must be at least 6 characters.');
    if (phone.length < 7) return showAlert('Please enter a valid contact phone number.');
    if (city.length < 2) return showAlert('Please enter your city.');
    if (address.length < 3) return showAlert('Please enter your pickup or organization address.');
    if (role === 'ngo' && regNo.length < 2) {
      return showAlert('Please enter your NGO registration number.');
    }

    const submitBtn = signupForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Creating account...';

    const profileDraft = {
      name,
      phone,
      city,
      address,
      role,
      orgName: orgName || name,
      orgType,
      regNo,
    };

    try {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      window.sessionStorage.setItem(PENDING_PROFILE_KEY, JSON.stringify(profileDraft));

      if (cred.user.emailVerified) {
        await saveUserProfile(cred.user, profileDraft);
        window.sessionStorage.removeItem(PENDING_PROFILE_KEY);
        redirectByRole(role);
      } else {
        await sendEmailVerification(cred.user);
        if (verifyEmailLabel) verifyEmailLabel.textContent = email;
        setView('verify');
        showAlert('Verification link sent! Please verify your email, then click "I\'ve Verified — Continue".', 'success');
      }
    } catch (error) {
      showAlert(friendlyAuthError(error));
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Create Account';
    }
  });

  // 4. Google Sign-In
  googleBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      clearAlert();
      btn.disabled = true;
      const originalText = btn.textContent;
      btn.textContent = 'Connecting to Google...';

      const selectedRole =
        signupForm?.querySelector('input[name="role"]:checked')?.value || 'donor';

      try {
        const result = await signInWithPopup(auth, googleProvider);
        await finishAuthenticatedUser(result.user, selectedRole);
      } catch (error) {
        showAlert(friendlyAuthError(error));
      } finally {
        btn.disabled = false;
        btn.textContent = originalText;
      }
    });
  });

  // 5. Complete Profile Form (after Google Sign-In)
  completeForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();
    const user = auth.currentUser;
    if (!user) {
      setView('login');
      return;
    }

    const fd = new FormData(completeForm);
    const role = String(fd.get('role') || 'donor');
    const name = String(fd.get('name') || '').trim();
    const phone = String(fd.get('phone') || '').trim();
    const city = String(fd.get('city') || '').trim();
    const address = String(fd.get('address') || '').trim();
    const orgName = String(fd.get('orgName') || '').trim();
    const orgType = String(fd.get('orgType') || 'Restaurant').trim();
    const regNo = String(fd.get('regNo') || '').trim();

    if (name.length < 2) return showAlert('Please enter your name or organization name.');
    if (phone.length < 7) return showAlert('Please enter a valid contact phone number.');
    if (city.length < 2) return showAlert('Please enter your city.');
    if (address.length < 3) return showAlert('Please enter your street address.');
    if (role === 'ngo' && regNo.length < 2) {
      return showAlert('Please enter your NGO registration number.');
    }

    const submitBtn = completeForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Saving profile...';

    try {
      await saveUserProfile(user, {
        name,
        phone,
        city,
        address,
        role,
        orgName: orgName || name,
        orgType,
        regNo,
      });
      redirectByRole(role);
    } catch (error) {
      showAlert('Could not save profile. Please verify your inputs and try again.');
      console.error(error);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Save & Open Dashboard';
    }
  });

  // 6. Email Verification Panel Actions
  resendVerifyBtn?.addEventListener('click', async () => {
    clearAlert();
    const user = auth.currentUser;
    if (!user) return;
    try {
      await sendEmailVerification(user);
      showAlert('Verification email re-sent. Please check your inbox.', 'success');
    } catch (error) {
      showAlert(friendlyAuthError(error));
    }
  });

  checkVerifyBtn?.addEventListener('click', async () => {
    clearAlert();
    const user = auth.currentUser;
    if (!user) return setView('login');

    checkVerifyBtn.disabled = true;
    checkVerifyBtn.textContent = 'Checking...';
    try {
      await user.reload();
      if (auth.currentUser?.emailVerified) {
        await auth.currentUser.getIdToken(true);
        await finishAuthenticatedUser(auth.currentUser);
      } else {
        showAlert('Your email is not verified yet. Click the link in your inbox, then try again.', 'info');
      }
    } catch (error) {
      showAlert(friendlyAuthError(error));
    } finally {
      checkVerifyBtn.disabled = false;
      checkVerifyBtn.textContent = "I've Verified — Continue";
    }
  });

  verifySignoutBtn?.addEventListener('click', async () => {
    await signOut(auth);
    setView('login');
  });
}

// Auto-initialize landing page when loaded on index.html
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initLandingPage);
} else {
  initLandingPage();
}
