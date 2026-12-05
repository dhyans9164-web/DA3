/**
 * FoodBridge — Donor Dashboard Controller (donor.html)
 *
 * Features:
 * - Strict route guard (verified donor only)
 * - Post Surplus Food form -> addDoc to /donations + atomic /stats/global increment
 * - Live "My Postings" feed via onSnapshot(where('donorId', '==', uid), limit(50))
 * - Status filtering (All / Available / Claimed / Picked Up / Expired)
 * - Edit & Delete available postings (inline confirmation, zero window.alert/confirm)
 * - "Mark as Picked Up" action on claimed items -> updates donation & global impact counters
 */

import {
  collection,
  addDoc,
  doc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  onSnapshot,
  Timestamp,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import {
  db,
  OperationType,
  handleFirestoreError,
  CATEGORY_LABELS,
  DIET_LABELS,
  STATUS_LABELS,
  DEFAULT_CATEGORY_IMAGES,
  sanitizeImageUrl,
  formatRelativeTime,
  getExpiryCountdown,
  showToast,
  initThemeToggle,
} from './firebase-config.js';
import { guardRoute, bindLogoutButtons, incrementGlobalStats } from './auth.js';
import { syncDonationToSupabase } from './supabase-client.js';

let currentUser = null;
let currentProfile = null;
let allPostings = [];
let activeFilter = 'all';
let editingDonationId = null;
let unsubscribePostings = null;

// ============================================================================
// 1. Bootstrap & Route Guard
// ============================================================================
async function initDonorDashboard() {
  initThemeToggle();
  bindLogoutButtons();
  initMobileSidebar();

  const { user, profile } = await guardRoute('donor');
  currentUser = user;
  currentProfile = profile;

  // Reveal dashboard shell
  document.getElementById('guard-loading')?.classList.add('hidden');
  document.getElementById('dashboard-shell')?.classList.remove('hidden');

  // Populate donor identity
  const displayName = profile.orgName || profile.name;
  setText('sidebar-donor-name', displayName);
  setText('sidebar-donor-meta', `${profile.orgType || 'Food Donor'} · ${profile.city}`);
  setText('welcome-heading', `Welcome, ${displayName}`);

  // Prefill Post Surplus Food form from profile
  const addressInput = document.getElementById('food-address');
  const phoneInput = document.getElementById('food-phone');
  if (addressInput && !addressInput.value) {
    addressInput.value = profile.address || profile.city || '';
  }
  if (phoneInput && !phoneInput.value) {
    phoneInput.value = profile.phone || '';
  }

  // Default "Best Before" to 4 hours from now
  setDefaultExpiryInput(document.getElementById('food-expires'));

  bindPostForm();
  bindFilterTabs();
  bindEditModal();
  bindPhotoPresets();
  subscribeToMyPostings();

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function setDefaultExpiryInput(input) {
  if (!input) return;
  const future = new Date(Date.now() + 4 * 60 * 60 * 1000);
  const local = new Date(future.getTime() - future.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
  input.value = local;
  const minNow = new Date(Date.now() - future.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
  input.min = minNow;
}

function initMobileSidebar() {
  const toggleBtn = document.getElementById('mobile-sidebar-toggle');
  const sidebar = document.getElementById('dashboard-sidebar');
  if (!toggleBtn || !sidebar) return;

  toggleBtn.addEventListener('click', () => {
    sidebar.classList.toggle('open');
  });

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

// ============================================================================
// 2. Post Surplus Food Form
// ============================================================================
function bindPhotoPresets() {
  const imageInput = document.getElementById('food-image');
  if (!imageInput) return;
  document.querySelectorAll('[data-photo-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.getAttribute('data-photo-preset');
      if (DEFAULT_CATEGORY_IMAGES[cat]) {
        imageInput.value = DEFAULT_CATEGORY_IMAGES[cat];
      }
    });
  });
}

function bindPostForm() {
  const form = document.getElementById('post-food-form');
  const alertBox = document.getElementById('post-form-alert');
  if (!form) return;

  const showFormAlert = (msg, type = 'error') => {
    alertBox.textContent = msg;
    alertBox.className = `form-alert show ${type}`;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertBox.className = 'form-alert';

    const fd = new FormData(form);
    const title = String(fd.get('title') || '').trim().slice(0, 120);
    const category = String(fd.get('category') || 'cooked_meal');
    const dietType = String(fd.get('dietType') || 'veg');
    const quantity = Number(fd.get('quantity'));
    const unit = String(fd.get('unit') || 'servings');
    const description = String(fd.get('description') || '').trim().slice(0, 600);
    const address = String(fd.get('address') || '').trim().slice(0, 240);
    const expiresRaw = String(fd.get('expiresAt') || '');
    const phone = String(fd.get('phone') || '').trim().slice(0, 24);
    const rawImageUrl = String(fd.get('imageUrl') || '').trim();

    if (title.length < 3) {
      return showFormAlert('Food title must be at least 3 characters.');
    }
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 10000) {
      return showFormAlert('Quantity must be a positive number up to 10,000.');
    }
    if (address.length < 3) {
      return showFormAlert('Please enter a valid pickup address.');
    }
    if (phone.length < 7) {
      return showFormAlert('Please enter a valid contact phone number.');
    }

    const expiresDate = new Date(expiresRaw);
    if (Number.isNaN(expiresDate.getTime()) || expiresDate.getTime() <= Date.now() + 5 * 60 * 1000) {
      return showFormAlert('Best-before time must be at least 5 minutes in the future.');
    }

    const imageUrl = rawImageUrl
      ? sanitizeImageUrl(rawImageUrl)
      : DEFAULT_CATEGORY_IMAGES[category] || '';

    if (rawImageUrl && !imageUrl) {
      return showFormAlert('Image URL must be a valid https:// link or leave blank for default.');
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Publishing...';

    const donorDisplayName = (currentProfile.orgName || currentProfile.name || 'Food Donor').slice(0, 120);

    const payload = {
      donorId: currentUser.uid,
      donorName: donorDisplayName,
      title,
      category,
      dietType,
      quantity,
      unit,
      description,
      address,
      expiresAt: Timestamp.fromDate(expiresDate),
      phone,
      imageUrl,
      status: 'available',
      claimedBy: null,
      claimedByName: null,
      claimedAt: null,
      pickedUpAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      const docRef = await addDoc(collection(db, 'donations'), payload);
      await incrementGlobalStats({ donationsPosted: 1 });
      syncDonationToSupabase(docRef.id, payload);

      form.reset();
      document.getElementById('food-address').value = currentProfile.address || currentProfile.city || '';
      document.getElementById('food-phone').value = currentProfile.phone || '';
      setDefaultExpiryInput(document.getElementById('food-expires'));

      showToast('Surplus posted live', `"${title}" is now visible to local NGOs.`, 'success');
    } catch (error) {
      showFormAlert('Could not publish donation. Please check your connection and try again.');
      handleFirestoreError(error, OperationType.CREATE, 'donations');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Publish Surplus Food';
    }
  });
}

// ============================================================================
// 3. Real-Time "My Postings" Listener & Stats Summary
// ============================================================================
function subscribeToMyPostings() {
  const listContainer = document.getElementById('postings-list');
  renderPostingsSkeleton(listContainer);

  const q = query(
    collection(db, 'donations'),
    where('donorId', '==', currentUser.uid),
    limit(50)
  );

  unsubscribePostings = onSnapshot(
    q,
    (snapshot) => {
      allPostings = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const aMs = a.createdAt?.toMillis?.() || Date.now();
          const bMs = b.createdAt?.toMillis?.() || Date.now();
          return bMs - aMs;
        });

      updateDonorStats();
      renderPostingsList();
    },
    (error) => {
      listContainer.textContent = '';
      const errDiv = document.createElement('div');
      errDiv.className = 'empty-state';
      const h3 = document.createElement('h3');
      h3.textContent = 'Unable to load postings';
      const p = document.createElement('p');
      p.textContent = 'Please refresh the page or check your connection.';
      errDiv.append(h3, p);
      listContainer.appendChild(errDiv);
      handleFirestoreError(error, OperationType.LIST, 'donations');
    }
  );

  window.addEventListener('beforeunload', () => {
    if (unsubscribePostings) unsubscribePostings();
  });
}

function getEffectiveStatus(item) {
  if (item.status === 'available' && item.expiresAt) {
    const { expired } = getExpiryCountdown(item.expiresAt);
    if (expired) return 'expired';
  }
  return item.status;
}

function updateDonorStats() {
  let total = allPostings.length;
  let active = 0;
  let claimed = 0;
  let pickedUp = 0;

  for (const item of allPostings) {
    const st = getEffectiveStatus(item);
    if (st === 'available') active += 1;
    else if (st === 'claimed') claimed += 1;
    else if (st === 'picked_up') pickedUp += 1;
  }

  setText('kpi-total-posted', String(total));
  setText('kpi-active', String(active));
  setText('kpi-claimed', String(claimed));
  setText('kpi-picked-up', String(pickedUp));
  setText('nav-count-postings', String(total));
}

function bindFilterTabs() {
  document.querySelectorAll('[data-status-filter]').forEach((tab) => {
    tab.addEventListener('click', () => {
      activeFilter = tab.getAttribute('data-status-filter') || 'all';
      document.querySelectorAll('[data-status-filter]').forEach((t) => {
        t.classList.toggle('active', t === tab);
      });
      renderPostingsList();
    });
  });
}

function renderPostingsSkeleton(container) {
  container.textContent = '';
  for (let i = 0; i < 3; i += 1) {
    const card = document.createElement('div');
    card.className = 'skeleton-card';
    card.innerHTML = `
      <div class="skeleton" style="height: 20px; width: 58%;"></div>
      <div class="skeleton" style="height: 14px; width: 82%;"></div>
      <div class="skeleton" style="height: 36px; width: 38%;"></div>
    `;
    container.appendChild(card);
  }
}

function renderPostingsList() {
  const container = document.getElementById('postings-list');
  if (!container) return;
  container.textContent = '';

  const filtered = allPostings.filter((item) => {
    if (activeFilter === 'all') return true;
    return getEffectiveStatus(item) === activeFilter;
  });

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const h3 = document.createElement('h3');
    h3.textContent =
      activeFilter === 'all' ? 'No surplus postings yet' : `No ${STATUS_LABELS[activeFilter] || activeFilter} postings`;
    const p = document.createElement('p');
    p.textContent =
      activeFilter === 'all'
        ? 'Use the Post Surplus Food form to share extra meals with verified local NGOs.'
        : 'Postings matching this status will appear here in real time.';
    empty.append(h3, p);
    container.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    container.appendChild(buildPostingCard(item));
  }

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function buildPostingCard(item) {
  const effStatus = getEffectiveStatus(item);
  const countdown = getExpiryCountdown(item.expiresAt);

  const card = document.createElement('article');
  card.className = 'posting-card';

  // Header: Title + Semantic Status Badge
  const header = document.createElement('div');
  header.className = 'posting-header';

  const titleWrap = document.createElement('div');
  const titleEl = document.createElement('h3');
  titleEl.className = 'food-card-title';
  titleEl.textContent = item.title;

  const metaLine = document.createElement('div');
  metaLine.className = 'meta-line';
  metaLine.textContent = `${CATEGORY_LABELS[item.category] || item.category} · ${DIET_LABELS[item.dietType] || item.dietType} · ${item.quantity} ${item.unit} · Posted ${formatRelativeTime(item.createdAt)}`;
  titleWrap.append(titleEl, metaLine);

  const badge = document.createElement('span');
  badge.className = `status-badge status-${effStatus}`;
  badge.textContent = STATUS_LABELS[effStatus] || effStatus;

  header.append(titleWrap, badge);
  card.appendChild(header);

  // Description (optional)
  if (item.description) {
    const desc = document.createElement('p');
    desc.className = 'food-card-desc';
    desc.textContent = item.description;
    card.appendChild(desc);
  }

  // Details Grid
  const details = document.createElement('div');
  details.className = 'food-card-details';

  const addDetail = (label, value, extraClass = '') => {
    const row = document.createElement('div');
    row.className = 'detail-row';
    const lbl = document.createElement('span');
    lbl.className = 'detail-row-label';
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = `detail-row-val ${extraClass}`.trim();
    val.textContent = value;
    row.append(lbl, val);
    details.appendChild(row);
  };

  addDetail('Pickup address', item.address);
  addDetail(
    'Best before',
    effStatus === 'picked_up' ? 'Completed' : countdown.label,
    `tabular ${countdown.urgent && effStatus === 'available' ? 'countdown-urgent' : ''}`
  );
  if (item.claimedByName) {
    addDetail('Claimed by NGO', item.claimedByName);
  }
  card.appendChild(details);

  // Action Buttons
  const actions = document.createElement('div');
  actions.className = 'posting-actions';

  // "Mark as Picked Up" — enabled strictly when status == "claimed"
  const pickupBtn = document.createElement('button');
  pickupBtn.type = 'button';
  pickupBtn.className = 'btn btn-primary btn-sm';
  pickupBtn.textContent = effStatus === 'picked_up' ? 'Picked Up' : 'Mark as Picked Up';
  pickupBtn.disabled = item.status !== 'claimed';
  if (item.status === 'claimed') {
    pickupBtn.addEventListener('click', () => handleMarkPickedUp(item, pickupBtn));
  }
  actions.appendChild(pickupBtn);

  // Edit & Delete — allowed strictly while item.status === 'available'
  if (item.status === 'available') {
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-secondary btn-sm';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => openEditModal(item));
    actions.appendChild(editBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn btn-danger btn-sm';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', () => handleInlineDelete(item, deleteBtn));
    actions.appendChild(deleteBtn);
  }

  card.appendChild(actions);
  return card;
}

// ============================================================================
// 4. Mark Picked Up, Edit & Delete Handlers
// ============================================================================
async function handleMarkPickedUp(item, btn) {
  btn.disabled = true;
  btn.textContent = 'Confirming...';

  const path = `donations/${item.id}`;
  try {
    await updateDoc(doc(db, 'donations', item.id), {
      status: 'picked_up',
      pickedUpAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Convert servings/kg to global impact counters (1 serving ≈ 0.4 kg, 1 kg ≈ 2.5 servings)
    const qty = Number(item.quantity || 0);
    const mealsDelta = item.unit === 'servings' ? Math.round(qty) : Math.round(qty * 2.5);
    const kgDelta = item.unit === 'kg' ? qty : Number((qty * 0.4).toFixed(1));

    await incrementGlobalStats({
      mealsSaved: mealsDelta,
      kgRescued: kgDelta,
    });

    showToast(
      'Pickup confirmed',
      `Added ${mealsDelta} meals (${kgDelta} kg) to FoodBridge community impact.`,
      'success'
    );
  } catch (error) {
    btn.disabled = false;
    btn.textContent = 'Mark as Picked Up';
    showToast('Update failed', 'Could not mark item as picked up. Please try again.', 'error');
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

async function handleInlineDelete(item, btn) {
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
  const path = `donations/${item.id}`;
  try {
    await deleteDoc(doc(db, 'donations', item.id));
    showToast('Posting removed', `"${item.title}" has been deleted.`, 'success');
  } catch (error) {
    btn.disabled = false;
    btn.textContent = 'Delete';
    showToast('Delete failed', 'Only available postings can be deleted.', 'error');
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// Edit Modal
function bindEditModal() {
  const modal = document.getElementById('edit-modal');
  const closeBtn = document.getElementById('edit-modal-close');
  const form = document.getElementById('edit-food-form');
  const alertBox = document.getElementById('edit-form-alert');
  if (!modal || !form) return;

  const closeModal = () => {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    editingDonationId = null;
    alertBox.className = 'form-alert';
  };

  closeBtn?.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editingDonationId) return;
    alertBox.className = 'form-alert';

    const fd = new FormData(form);
    const title = String(fd.get('title') || '').trim().slice(0, 120);
    const category = String(fd.get('category') || 'cooked_meal');
    const dietType = String(fd.get('dietType') || 'veg');
    const quantity = Number(fd.get('quantity'));
    const unit = String(fd.get('unit') || 'servings');
    const description = String(fd.get('description') || '').trim().slice(0, 600);
    const address = String(fd.get('address') || '').trim().slice(0, 240);
    const phone = String(fd.get('phone') || '').trim().slice(0, 24);
    const expiresRaw = String(fd.get('expiresAt') || '');
    const rawImg = String(fd.get('imageUrl') || '').trim();

    if (title.length < 3 || !Number.isFinite(quantity) || quantity <= 0 || address.length < 3) {
      alertBox.textContent = 'Please verify title, quantity, and pickup address.';
      alertBox.className = 'form-alert show error';
      return;
    }

    const expiresDate = new Date(expiresRaw);
    if (Number.isNaN(expiresDate.getTime())) {
      alertBox.textContent = 'Please select a valid best-before date and time.';
      alertBox.className = 'form-alert show error';
      return;
    }

    const imageUrl = rawImg ? sanitizeImageUrl(rawImg) : '';
    if (rawImg && !imageUrl) {
      alertBox.textContent = 'Image URL must start with https:// or be left blank.';
      alertBox.className = 'form-alert show error';
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Saving...';

    const path = `donations/${editingDonationId}`;
    try {
      await updateDoc(doc(db, 'donations', editingDonationId), {
        title,
        category,
        dietType,
        quantity,
        unit,
        description,
        address,
        phone,
        expiresAt: Timestamp.fromDate(expiresDate),
        imageUrl,
        updatedAt: serverTimestamp(),
      });
      showToast('Posting updated', `"${title}" changes saved.`, 'success');
      closeModal();
    } catch (error) {
      alertBox.textContent = 'Could not update posting. It may have already been claimed.';
      alertBox.className = 'form-alert show error';
      handleFirestoreError(error, OperationType.UPDATE, path);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Save Changes';
    }
  });
}

function openEditModal(item) {
  const modal = document.getElementById('edit-modal');
  const form = document.getElementById('edit-food-form');
  if (!modal || !form) return;

  editingDonationId = item.id;
  form.elements.title.value = item.title || '';
  form.elements.category.value = item.category || 'cooked_meal';
  form.elements.dietType.value = item.dietType || 'veg';
  form.elements.quantity.value = item.quantity || 1;
  form.elements.unit.value = item.unit || 'servings';
  form.elements.description.value = item.description || '';
  form.elements.address.value = item.address || '';
  form.elements.phone.value = item.phone || '';
  form.elements.imageUrl.value = item.imageUrl || '';

  if (item.expiresAt?.toDate) {
    const dt = item.expiresAt.toDate();
    const local = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    form.elements.expiresAt.value = local;
  }

  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
}

// Launch
initDonorDashboard();
