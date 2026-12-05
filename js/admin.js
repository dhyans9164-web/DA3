/**
 * FoodBridge — Admin Dashboard Controller (admin.html)
 *
 * Allows the authorized administrator (dhyans9164@gmail.com) to:
 * - Retrieve and view all Supabase `pickup_bookings`, Supabase `donations`,
 *   and real-time Firebase Firestore `donations`
 * - Search, filter by status, and export CSV (with formula-injection neutralization)
 * - Edit any donation/booking record
 * - Quickly Confirm / Mark Picked Up / Cancel donations, or permanently delete
 */

import {
  GoogleAuthProvider,
  signInWithPopup,
  signOut as firebaseSignOut,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  collection,
  doc,
  query,
  limit,
  onSnapshot,
  updateDoc,
  deleteDoc,
  Timestamp,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import {
  auth,
  db,
  OperationType,
  handleFirestoreError,
  CATEGORY_LABELS,
  DIET_LABELS,
  STATUS_LABELS,
  formatRelativeTime,
  showToast,
  initThemeToggle,
} from './firebase-config.js';
import {
  signInSupabaseAdmin,
  signUpSupabaseAdmin,
  signOutSupabaseAdmin,
  fetchAllSupabaseBookings,
  updateSupabaseBooking,
  deleteSupabaseBooking,
  fetchAllSupabaseDonations,
  updateSupabaseDonation,
  deleteSupabaseDonation,
} from './supabase-client.js';

const ADMIN_EMAIL = 'dhyans9164@gmail.com';
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

let activeTab = 'supabase_bookings'; // 'supabase_bookings' | 'supabase_donations' | 'firebase_donations'
let sbUser = null;
let fbUser = null;
let fbUnsub = null;

let sbBookings = [];
let sbDonations = [];
let fbDonations = [];

let editingContext = null; // { source, record }

// ============================================================================
// 1. Initialization
// ============================================================================
function initAdminDashboard() {
  initThemeToggle();
  initMobileSidebar();
  bindTabSwitchers();
  bindSupabaseAuth();
  bindFirebaseAuth();
  bindToolbarControls();
  bindEditModal();

  // Track Firebase Admin auth state
  onAuthStateChanged(auth, (user) => {
    if (user && user.emailVerified && user.email?.toLowerCase() === ADMIN_EMAIL) {
      fbUser = user;
      subscribeFirebaseDonations();
    } else {
      fbUser = null;
      if (fbUnsub) {
        fbUnsub();
        fbUnsub = null;
      }
      fbDonations = [];
      setText('count-fb-donations', '0');
    }
    syncHeaderIdentity();
    renderActiveTab();
  });

  renderActiveTab();
  if (window.lucide) window.lucide.createIcons();
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function initMobileSidebar() {
  const toggleBtn = document.getElementById('mobile-sidebar-toggle');
  const sidebar = document.getElementById('dashboard-sidebar');
  if (!toggleBtn || !sidebar) return;

  toggleBtn.addEventListener('click', () => sidebar.classList.toggle('open'));
  document.addEventListener('click', (e) => {
    if (
      sidebar.classList.contains('open') &&
      !sidebar.contains(e.target) &&
      !toggleBtn.contains(e.target)
    ) {
      sidebar.classList.remove('open');
    }
  });
}

function syncHeaderIdentity() {
  const signedInEmail = sbUser?.email || fbUser?.email || null;
  const logoutBtn = document.getElementById('admin-logout-btn');
  if (signedInEmail) {
    setText('admin-user-label', 'FoodBridge Admin');
    setText('admin-user-email', signedInEmail);
    logoutBtn?.classList.remove('hidden');
  } else {
    setText('admin-user-label', 'Admin Console');
    setText('admin-user-email', 'Sign in to manage records');
    logoutBtn?.classList.add('hidden');
  }
}

// ============================================================================
// 2. Authentication (Supabase Admin + Firebase Admin)
// ============================================================================
function bindSupabaseAuth() {
  const form = document.getElementById('sb-admin-login-form');
  const signupBtn = document.getElementById('sb-signup-btn');
  const alertBox = document.getElementById('sb-auth-alert');
  const logoutBtn = document.getElementById('admin-logout-btn');

  const showAlert = (msg, type = 'error') => {
    alertBox.textContent = msg;
    alertBox.className = `form-alert show ${type}`;
  };

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertBox.className = 'form-alert';
    const fd = new FormData(form);
    const email = String(fd.get('email') || '').trim().toLowerCase();
    const password = String(fd.get('password') || '');

    if (!email || password.length < 6) {
      return showAlert('Please enter your admin email and password (at least 6 characters).');
    }

    const submitBtn = document.getElementById('sb-login-submit');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Signing in...';

    try {
      sbUser = await signInSupabaseAdmin(email, password);
      syncHeaderIdentity();
      await loadSupabaseData();
      showToast('Supabase connected', 'Loaded your database records.', 'success');
    } catch (error) {
      showAlert(error?.message || 'Sign in failed.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Sign In';
    }
  });

  signupBtn?.addEventListener('click', async () => {
    alertBox.className = 'form-alert';
    const email = String(document.getElementById('sb-admin-email')?.value || '').trim().toLowerCase();
    const password = String(document.getElementById('sb-admin-password')?.value || '');

    if (email !== ADMIN_EMAIL) {
      return showAlert(`Admin access is configured for ${ADMIN_EMAIL}.`);
    }
    if (password.length < 6) {
      return showAlert('Choose a password of at least 6 characters.');
    }

    signupBtn.disabled = true;
    signupBtn.textContent = 'Creating...';

    try {
      const data = await signUpSupabaseAdmin(email, password);
      if (data.session && data.user) {
        sbUser = data.user;
        syncHeaderIdentity();
        await loadSupabaseData();
        showToast('Admin account ready', 'Signed in to Supabase Admin.', 'success');
      } else {
        showAlert(
          'Admin account created! Check your inbox for the Supabase confirmation link, then click Sign In.',
          'success'
        );
      }
    } catch (error) {
      showAlert(error?.message || 'Could not create admin account.');
    } finally {
      signupBtn.disabled = false;
      signupBtn.textContent = 'Create Admin Account';
    }
  });

  logoutBtn?.addEventListener('click', async () => {
    await Promise.allSettled([signOutSupabaseAdmin(), firebaseSignOut(auth)]);
    sbUser = null;
    fbUser = null;
    sbBookings = [];
    sbDonations = [];
    fbDonations = [];
    setText('count-sb-bookings', '0');
    setText('count-sb-donations', '0');
    setText('count-fb-donations', '0');
    syncHeaderIdentity();
    renderActiveTab();
    showToast('Signed out', 'Admin session closed.', 'success');
  });
}

function bindFirebaseAuth() {
  const googleBtn = document.getElementById('fb-admin-google-btn');
  const alertBox = document.getElementById('fb-auth-alert');

  googleBtn?.addEventListener('click', async () => {
    alertBox.className = 'form-alert';
    googleBtn.disabled = true;
    googleBtn.textContent = 'Connecting to Google...';

    try {
      const result = await signInWithPopup(auth, googleProvider);
      if (result.user.email?.toLowerCase() !== ADMIN_EMAIL) {
        await firebaseSignOut(auth);
        alertBox.textContent = `Access restricted. Please sign in with ${ADMIN_EMAIL}.`;
        alertBox.className = 'form-alert show error';
      } else {
        showToast('Firebase Admin connected', 'Live Firestore donations loaded.', 'success');
      }
    } catch (error) {
      alertBox.textContent = error?.message || 'Google sign-in failed.';
      alertBox.className = 'form-alert show error';
    } finally {
      googleBtn.disabled = false;
      googleBtn.textContent = 'Continue with Google';
    }
  });
}

// ============================================================================
// 3. Data Fetching (Supabase & Firebase Real-Time)
// ============================================================================
async function loadSupabaseData() {
  if (!sbUser) return;
  const listEl = document.getElementById('admin-records-list');
  renderSkeleton(listEl);

  try {
    const [bookings, donations] = await Promise.all([
      fetchAllSupabaseBookings(),
      fetchAllSupabaseDonations(),
    ]);
    sbBookings = bookings;
    sbDonations = donations;
    setText('count-sb-bookings', String(sbBookings.length));
    setText('count-sb-donations', String(sbDonations.length));
    renderActiveTab();
  } catch (error) {
    renderActiveTab();
    showToast('Could not load Supabase data', error?.message || 'Check your RLS policies.', 'error');
    if (listEl) {
      listEl.textContent = '';
      listEl.appendChild(
        buildEmptyState('Supabase permissions required', error?.message || 'Run supabase-schema.sql.')
      );
    }
  }
}

function subscribeFirebaseDonations() {
  if (fbUnsub) fbUnsub();
  const q = query(collection(db, 'donations'), limit(100));
  fbUnsub = onSnapshot(
    q,
    (snapshot) => {
      fbDonations = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
      setText('count-fb-donations', String(fbDonations.length));
      if (activeTab === 'firebase_donations') {
        renderActiveTab();
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'donations');
    }
  );
}

// ============================================================================
// 4. Tabs, Filtering, KPIs & Rendering
// ============================================================================
function bindTabSwitchers() {
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.getAttribute('data-admin-tab') || 'supabase_bookings';
      document.querySelectorAll('[data-admin-tab]').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-admin-tab') === activeTab);
      });
      document.getElementById('dashboard-sidebar')?.classList.remove('open');
      renderActiveTab();
    });
  });
}

function bindToolbarControls() {
  document.getElementById('admin-search')?.addEventListener('input', renderRecordsList);
  document.getElementById('admin-status-filter')?.addEventListener('change', renderRecordsList);
  document.getElementById('admin-refresh-btn')?.addEventListener('click', () => {
    if (activeTab === 'firebase_donations') {
      showToast('Live sync active', 'Firestore donations update in real time automatically.', 'success');
    } else {
      loadSupabaseData();
    }
  });
  document.getElementById('admin-export-btn')?.addEventListener('click', exportCurrentCsv);
}

function getCurrentRecords() {
  if (activeTab === 'supabase_bookings') return sbBookings;
  if (activeTab === 'supabase_donations') return sbDonations;
  return fbDonations;
}

function renderActiveTab() {
  const sbGate = document.getElementById('supabase-auth-gate');
  const fbGate = document.getElementById('firebase-auth-gate');
  const dataSection = document.getElementById('admin-data-section');

  if (activeTab === 'supabase_bookings') {
    setText('admin-view-title', 'Pickup Bookings (Supabase)');
    setText('admin-view-subtitle', 'All booking form entries and NGO pickup claims saved in Supabase.');
  } else if (activeTab === 'supabase_donations') {
    setText('admin-view-title', 'Surplus Donations (Supabase)');
    setText('admin-view-subtitle', 'Donations mirrored from donor postings into your Supabase database.');
  } else {
    setText('admin-view-title', 'Live Donations (Firebase Firestore)');
    setText('admin-view-subtitle', 'Real-time active, claimed, picked up, and cancelled donations.');
  }

  const isSupabaseTab = activeTab !== 'firebase_donations';
  const isAuthed = isSupabaseTab ? Boolean(sbUser) : Boolean(fbUser);

  sbGate?.classList.toggle('hidden', !isSupabaseTab || isAuthed);
  fbGate?.classList.toggle('hidden', isSupabaseTab || isAuthed);
  dataSection?.classList.toggle('hidden', !isAuthed);

  updateKpis(isAuthed ? getCurrentRecords() : []);
  if (isAuthed) {
    renderRecordsList();
  }
}

function updateKpis(records) {
  let active = 0;
  let claimed = 0;
  let closed = 0;

  for (const r of records) {
    const s = r.status || '';
    if (s === 'available' || s === 'pending') active += 1;
    else if (s === 'claimed' || s === 'confirmed') claimed += 1;
    else closed += 1;
  }

  setText('kpi-admin-total', String(records.length));
  setText('kpi-admin-active', String(active));
  setText('kpi-admin-claimed', String(claimed));
  setText('kpi-admin-closed', String(closed));
}

function getFilteredRecords() {
  const keyword = (document.getElementById('admin-search')?.value || '').trim().toLowerCase();
  const statusFilter = document.getElementById('admin-status-filter')?.value || 'all';
  const records = getCurrentRecords();

  return records.filter((item) => {
    if (statusFilter !== 'all' && item.status !== statusFilter) return false;
    if (keyword) {
      const hay = JSON.stringify(item).toLowerCase();
      if (!hay.includes(keyword)) return false;
    }
    return true;
  });
}

function renderSkeleton(container) {
  if (!container) return;
  container.textContent = '';
  for (let i = 0; i < 3; i += 1) {
    const card = document.createElement('div');
    card.className = 'skeleton-card';
    card.innerHTML = `
      <div class="skeleton" style="height: 20px; width: 45%;"></div>
      <div class="skeleton" style="height: 14px; width: 78%;"></div>
      <div class="skeleton" style="height: 36px; width: 32%;"></div>
    `;
    container.appendChild(card);
  }
}

function renderRecordsList() {
  const container = document.getElementById('admin-records-list');
  if (!container) return;
  container.textContent = '';

  const filtered = getFilteredRecords();
  if (filtered.length === 0) {
    container.appendChild(
      buildEmptyState(
        'No records found',
        'Submit a booking on the landing page or post a donation as a donor to see entries here.'
      )
    );
    return;
  }

  for (const item of filtered) {
    container.appendChild(buildAdminCard(activeTab, item));
  }

  if (window.lucide) window.lucide.createIcons();
}

function buildAdminCard(source, item) {
  const card = document.createElement('article');
  card.className = 'posting-card';

  const header = document.createElement('div');
  header.className = 'posting-header';

  const titleWrap = document.createElement('div');
  const titleEl = document.createElement('h3');
  titleEl.className = 'food-card-title';

  const metaEl = document.createElement('div');
  metaEl.className = 'meta-line';

  if (source === 'supabase_bookings') {
    titleEl.textContent = `${item.organization || item.full_name} — ${CATEGORY_LABELS[item.food_type] || item.food_type}`;
    metaEl.textContent = `${item.full_name} · ${item.role === 'ngo' ? 'NGO' : 'Donor'} · ${item.estimated_servings} servings · ${formatRelativeTime(item.created_at)}`;
  } else if (source === 'supabase_donations') {
    titleEl.textContent = item.title;
    metaEl.textContent = `${item.donor_name} · ${CATEGORY_LABELS[item.category] || item.category} · ${DIET_LABELS[item.diet_type] || item.diet_type} · ${item.quantity} ${item.unit} · ${formatRelativeTime(item.created_at)}`;
  } else {
    titleEl.textContent = item.title;
    metaEl.textContent = `${item.donorName} · ${CATEGORY_LABELS[item.category] || item.category} · ${DIET_LABELS[item.dietType] || item.dietType} · ${item.quantity} ${item.unit} · ${formatRelativeTime(item.createdAt)}`;
  }

  titleWrap.append(titleEl, metaEl);

  const badge = document.createElement('span');
  badge.className = `status-badge status-${item.status || 'pending'}`;
  badge.textContent = STATUS_LABELS[item.status] || item.status;

  header.append(titleWrap, badge);
  card.appendChild(header);

  const notesText = source === 'supabase_bookings' ? item.notes : item.description;
  if (notesText) {
    const desc = document.createElement('p');
    desc.className = 'food-card-desc';
    desc.textContent = notesText;
    card.appendChild(desc);
  }

  // Detail Rows
  const details = document.createElement('div');
  details.className = 'food-card-details';

  const addDetail = (label, value, isTel = false) => {
    if (!value) return;
    const row = document.createElement('div');
    row.className = 'detail-row';
    const l = document.createElement('span');
    l.className = 'detail-row-label';
    l.textContent = label;
    if (isTel) {
      const a = document.createElement('a');
      a.className = 'detail-row-val link-btn tabular';
      a.href = `tel:${value}`;
      a.textContent = value;
      row.append(l, a);
    } else {
      const v = document.createElement('span');
      v.className = 'detail-row-val';
      v.textContent = value;
      row.append(l, v);
    }
    details.appendChild(row);
  };

  if (source === 'supabase_bookings') {
    addDetail('Email', item.email);
    addDetail('Phone', item.phone, true);
    addDetail('Pickup address', item.pickup_address);
    addDetail('Scheduled time', formatDateTime(item.pickup_datetime));
  } else if (source === 'supabase_donations') {
    addDetail('Phone', item.phone, true);
    addDetail('Pickup address', item.address);
    addDetail('Best before', formatDateTime(item.expires_at));
  } else {
    addDetail('Phone', item.phone, true);
    addDetail('Pickup address', item.address);
    addDetail('Best before', formatDateTime(item.expiresAt));
    if (item.claimedByName) addDetail('Claimed by NGO', item.claimedByName);
  }

  card.appendChild(details);

  // Admin Action Row (Edit, Quick Complete/Confirm, Cancel, Permanent Delete)
  const actions = document.createElement('div');
  actions.className = 'posting-actions';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'btn btn-secondary btn-sm';
  editBtn.textContent = 'Edit';
  editBtn.addEventListener('click', () => openEditModal(source, item));
  actions.appendChild(editBtn);

  // Quick status progression button
  const doneStatus = source === 'supabase_bookings' ? 'completed' : 'picked_up';
  if (item.status !== doneStatus && item.status !== 'cancelled') {
    const completeBtn = document.createElement('button');
    completeBtn.type = 'button';
    completeBtn.className = 'btn btn-primary btn-sm';
    completeBtn.textContent = source === 'supabase_bookings' ? 'Mark Completed' : 'Mark Picked Up';
    completeBtn.addEventListener('click', () => handleQuickStatus(source, item, doneStatus, completeBtn));
    actions.appendChild(completeBtn);
  }

  // Cancel Donation / Booking button
  if (item.status !== 'cancelled') {
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-danger btn-sm';
    cancelBtn.textContent = 'Cancel Donation';
    cancelBtn.addEventListener('click', () => handleCancelAction(source, item, cancelBtn));
    actions.appendChild(cancelBtn);
  }

  // Permanent Delete (two-step inline confirmation)
  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'btn btn-ghost btn-sm';
  deleteBtn.textContent = 'Delete';
  deleteBtn.addEventListener('click', () => handleDeleteAction(source, item, deleteBtn));
  actions.appendChild(deleteBtn);

  card.appendChild(actions);
  return card;
}

// ============================================================================
// 5. Admin Mutations (Quick Status, Cancel, Delete, Edit Modal)
// ============================================================================
async function handleQuickStatus(source, item, nextStatus, btn) {
  btn.disabled = true;
  btn.textContent = 'Updating...';
  try {
    if (source === 'supabase_bookings') {
      await updateSupabaseBooking(item.id, { status: nextStatus });
      await loadSupabaseData();
    } else if (source === 'supabase_donations') {
      await updateSupabaseDonation(item.id, { status: nextStatus });
      await loadSupabaseData();
    } else {
      const updates = {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      };
      if (nextStatus === 'picked_up') updates.pickedUpAt = serverTimestamp();
      await updateDoc(doc(db, 'donations', item.id), updates);
    }
    showToast('Status updated', `Marked as ${STATUS_LABELS[nextStatus] || nextStatus}.`, 'success');
  } catch (error) {
    btn.disabled = false;
    btn.textContent = 'Retry';
    showToast('Update failed', error?.message || 'Could not update status.', 'error');
  }
}

async function handleCancelAction(source, item, btn) {
  if (btn.dataset.armed !== 'true') {
    btn.dataset.armed = 'true';
    btn.textContent = 'Confirm Cancel';
    window.setTimeout(() => {
      if (btn.isConnected && btn.dataset.armed === 'true') {
        btn.dataset.armed = 'false';
        btn.textContent = 'Cancel Donation';
      }
    }, 4000);
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Cancelling...';

  try {
    if (source === 'supabase_bookings') {
      await updateSupabaseBooking(item.id, { status: 'cancelled' });
      await loadSupabaseData();
    } else if (source === 'supabase_donations') {
      await updateSupabaseDonation(item.id, { status: 'cancelled' });
      await loadSupabaseData();
    } else {
      await updateDoc(doc(db, 'donations', item.id), {
        status: 'cancelled',
        updatedAt: serverTimestamp(),
      });
    }
    showToast('Donation cancelled', 'Status set to Cancelled.', 'success');
  } catch (error) {
    btn.disabled = false;
    btn.textContent = 'Cancel Donation';
    showToast('Cancel failed', error?.message || 'Could not cancel record.', 'error');
  }
}

async function handleDeleteAction(source, item, btn) {
  if (btn.dataset.armed !== 'true') {
    btn.dataset.armed = 'true';
    btn.textContent = 'Confirm Delete';
    window.setTimeout(() => {
      if (btn.isConnected && btn.dataset.armed === 'true') {
        btn.dataset.armed = 'false';
        btn.textContent = 'Delete';
      }
    }, 4000);
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Deleting...';

  try {
    if (source === 'supabase_bookings') {
      await deleteSupabaseBooking(item.id);
      await loadSupabaseData();
    } else if (source === 'supabase_donations') {
      await deleteSupabaseDonation(item.id);
      await loadSupabaseData();
    } else {
      await deleteDoc(doc(db, 'donations', item.id));
    }
    showToast('Record deleted', 'Entry permanently removed from the database.', 'success');
  } catch (error) {
    btn.disabled = false;
    btn.textContent = 'Delete';
    showToast('Delete failed', error?.message || 'Could not delete record.', 'error');
  }
}

function bindEditModal() {
  const modal = document.getElementById('admin-edit-modal');
  const closeBtn = document.getElementById('admin-edit-close');
  const form = document.getElementById('admin-edit-form');
  const alertBox = document.getElementById('admin-edit-alert');
  if (!modal || !form) return;

  const closeModal = () => {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    editingContext = null;
    alertBox.className = 'form-alert';
  };

  closeBtn?.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editingContext) return;
    alertBox.className = 'form-alert';

    const { source, record } = editingContext;
    const fd = new FormData(form);
    const primaryText = String(fd.get('primaryText') || '').trim();
    const orgText = String(fd.get('orgText') || '').trim();
    const status = String(fd.get('status') || '');
    const category = String(fd.get('category') || 'cooked_meal');
    const quantity = Number(fd.get('quantity'));
    const phone = String(fd.get('phone') || '').trim();
    const address = String(fd.get('address') || '').trim();
    const notes = String(fd.get('notes') || '').trim();
    const dtRaw = String(fd.get('datetime') || '');
    const dtParsed = new Date(dtRaw);

    if (primaryText.length < 2 || address.length < 3 || !Number.isFinite(quantity) || quantity <= 0) {
      alertBox.textContent = 'Please fill in all required fields with valid values.';
      alertBox.className = 'form-alert show error';
      return;
    }
    if (Number.isNaN(dtParsed.getTime())) {
      alertBox.textContent = 'Please pick a valid date and time.';
      alertBox.className = 'form-alert show error';
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Saving...';

    try {
      if (source === 'supabase_bookings') {
        await updateSupabaseBooking(record.id, {
          full_name: primaryText,
          organization: orgText,
          status,
          food_type: category,
          estimated_servings: quantity,
          phone,
          pickup_address: address,
          pickup_datetime: dtParsed.toISOString(),
          notes,
        });
        await loadSupabaseData();
      } else if (source === 'supabase_donations') {
        await updateSupabaseDonation(record.id, {
          title: primaryText,
          donor_name: orgText,
          status,
          category,
          quantity,
          phone,
          address,
          expires_at: dtParsed.toISOString(),
          description: notes,
        });
        await loadSupabaseData();
      } else {
        const fbUpdates = {
          title: primaryText.slice(0, 120),
          status,
          category,
          quantity,
          phone: phone.slice(0, 24),
          address: address.slice(0, 240),
          expiresAt: Timestamp.fromDate(dtParsed),
          description: notes.slice(0, 600),
          updatedAt: serverTimestamp(),
        };
        if (status === 'picked_up' && !record.pickedUpAt) {
          fbUpdates.pickedUpAt = serverTimestamp();
        }
        await updateDoc(doc(db, 'donations', record.id), fbUpdates);
      }

      showToast('Changes saved', 'Database record updated.', 'success');
      closeModal();
    } catch (error) {
      alertBox.textContent = error?.message || 'Could not save changes.';
      alertBox.className = 'form-alert show error';
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Save Changes';
    }
  });
}

function openEditModal(source, record) {
  const modal = document.getElementById('admin-edit-modal');
  const form = document.getElementById('admin-edit-form');
  const statusSelect = document.getElementById('adm-status');
  if (!modal || !form || !statusSelect) return;

  editingContext = { source, record };

  const statusOptions =
    source === 'supabase_bookings'
      ? ['pending', 'claimed', 'confirmed', 'completed', 'cancelled']
      : ['available', 'claimed', 'picked_up', 'expired', 'cancelled'];

  statusSelect.textContent = '';
  for (const st of statusOptions) {
    const opt = document.createElement('option');
    opt.value = st;
    opt.textContent = STATUS_LABELS[st] || st;
    statusSelect.appendChild(opt);
  }

  if (source === 'supabase_bookings') {
    setText('admin-edit-title', 'Edit Pickup Booking');
    setText('edit-primary-label', 'Contact full name');
    setText('edit-org-label', 'Organization / Venue');
    setText('edit-qty-label', 'Estimated servings');
    setText('edit-date-label', 'Preferred pickup time');
    form.elements.primaryText.value = record.full_name || '';
    form.elements.orgText.value = record.organization || '';
    form.elements.category.value = record.food_type || 'cooked_meal';
    form.elements.quantity.value = record.estimated_servings || 1;
    form.elements.phone.value = record.phone || '';
    form.elements.address.value = record.pickup_address || '';
    form.elements.notes.value = record.notes || '';
    form.elements.datetime.value = toLocalInputDate(record.pickup_datetime);
  } else if (source === 'supabase_donations') {
    setText('admin-edit-title', 'Edit Supabase Donation');
    setText('edit-primary-label', 'Food title');
    setText('edit-org-label', 'Donor name');
    setText('edit-qty-label', `Quantity (${record.unit || 'servings'})`);
    setText('edit-date-label', 'Best before');
    form.elements.primaryText.value = record.title || '';
    form.elements.orgText.value = record.donor_name || '';
    form.elements.category.value = record.category || 'cooked_meal';
    form.elements.quantity.value = record.quantity || 1;
    form.elements.phone.value = record.phone || '';
    form.elements.address.value = record.address || '';
    form.elements.notes.value = record.description || '';
    form.elements.datetime.value = toLocalInputDate(record.expires_at);
  } else {
    setText('admin-edit-title', 'Edit Live Firestore Donation');
    setText('edit-primary-label', 'Food title');
    setText('edit-org-label', 'Donor name (read-only on live feed)');
    setText('edit-qty-label', `Quantity (${record.unit || 'servings'})`);
    setText('edit-date-label', 'Best before');
    form.elements.primaryText.value = record.title || '';
    form.elements.orgText.value = record.donorName || '';
    form.elements.category.value = record.category || 'cooked_meal';
    form.elements.quantity.value = record.quantity || 1;
    form.elements.phone.value = record.phone || '';
    form.elements.address.value = record.address || '';
    form.elements.notes.value = record.description || '';
    form.elements.datetime.value = toLocalInputDate(record.expiresAt);
  }

  form.elements.status.value = record.status || statusOptions[0];
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
}

// ============================================================================
// 6. Utilities (Date Formatting, Empty State, Safe CSV Export)
// ============================================================================
function toLocalInputDate(val) {
  if (!val) return '';
  const dt = typeof val.toDate === 'function' ? val.toDate() : new Date(val);
  if (Number.isNaN(dt.getTime())) return '';
  return new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function formatDateTime(val) {
  if (!val) return '—';
  const dt = typeof val.toDate === 'function' ? val.toDate() : new Date(val);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function buildEmptyState(title, subtitle) {
  const wrap = document.createElement('div');
  wrap.className = 'empty-state';
  const h3 = document.createElement('h3');
  h3.textContent = title;
  const p = document.createElement('p');
  p.textContent = subtitle;
  wrap.append(h3, p);
  return wrap;
}

function csvSafeCell(value) {
  let str = String(value ?? '').replace(/\r?\n/g, ' ');
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function exportCurrentCsv() {
  const rows = getFilteredRecords();
  if (rows.length === 0) {
    showToast('Nothing to export', 'No matching records in the current view.', 'error');
    return;
  }

  const headers = Object.keys(rows[0]).filter((k) => k !== 'imageUrl');
  const lines = [
    headers.map(csvSafeCell).join(','),
    ...rows.map((r) =>
      headers
        .map((h) => {
          const val = r[h];
          if (val && typeof val.toDate === 'function') return csvSafeCell(val.toDate().toISOString());
          return csvSafeCell(val);
        })
        .join(',')
    ),
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `foodbridge-${activeTab}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

initAdminDashboard();
