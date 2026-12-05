/**
 * FoodBridge — Supabase Client & Database Integration
 *
 * Connects to Supabase via the official JS v2 ESM SDK from CDN.
 * Reads VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY from Vite env
 * (configured in .env; never hardcode credentials in source files).
 */

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const SUPABASE_URL =
  (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SUPABASE_URL) ||
  '';

const SUPABASE_PUBLISHABLE_KEY =
  (typeof import.meta !== 'undefined' &&
    import.meta.env &&
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) ||
  '';

export const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);

// Public write-only client for anonymous booking submissions
export const supabase = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    })
  : null;

// Dedicated authenticated client for admin.html (stores session in memory only — never localStorage)
export const supabaseAdmin = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    })
  : null;

// ============================================================================
// 1. Public Write Operations (Landing Booking Form + Dashboard Sync)
// ============================================================================

export async function submitPickupBooking(rawInput) {
  if (!supabase) {
    throw new Error('Booking service is not configured yet. Please check your Supabase setup.');
  }

  const fullName = String(rawInput.full_name || '').trim().slice(0, 100);
  const email = String(rawInput.email || '').trim().toLowerCase().slice(0, 160);
  const phone = String(rawInput.phone || '').trim().slice(0, 24);
  const organization = String(rawInput.organization || '').trim().slice(0, 120);
  const role = rawInput.role === 'ngo' ? 'ngo' : 'donor';
  const foodType = String(rawInput.food_type || 'cooked_meal').trim().slice(0, 60);
  const servings = Number(rawInput.estimated_servings);
  const pickupAddress = String(rawInput.pickup_address || '').trim().slice(0, 240);
  const pickupDatetimeRaw = String(rawInput.pickup_datetime || '').trim();
  const notes = String(rawInput.notes || '').trim().slice(0, 600);

  if (fullName.length < 2) {
    throw new Error('Please enter your full name (at least 2 characters).');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Please enter a valid email address.');
  }
  if (phone.length < 7) {
    throw new Error('Please enter a valid contact phone number.');
  }
  if (!Number.isFinite(servings) || servings < 1 || servings > 10000) {
    throw new Error('Estimated servings must be between 1 and 10,000.');
  }
  if (pickupAddress.length < 3) {
    throw new Error('Please enter a complete pickup address.');
  }

  const parsedDate = new Date(pickupDatetimeRaw);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new Error('Please select a valid preferred pickup date and time.');
  }

  const record = {
    full_name: fullName,
    email,
    phone,
    organization: organization || fullName,
    role,
    food_type: foodType,
    estimated_servings: Math.round(servings),
    pickup_address: pickupAddress,
    pickup_datetime: parsedDate.toISOString(),
    notes,
    status: 'pending',
  };

  const { error } = await supabase.from('pickup_bookings').insert([record]);

  if (error) {
    console.warn('Supabase booking insert rejected:', error.code || error.message);
    if (error.code === '42P01' || error.message?.includes('Could not find the table')) {
      throw new Error(
        'The pickup_bookings table has not been created in Supabase yet. Run supabase-schema.sql in your Supabase SQL Editor first.'
      );
    }
    if (error.code === '42501') {
      throw new Error(
        'Database insert permission is not granted yet. Run the GRANT INSERT statements from supabase-schema.sql in your Supabase SQL Editor.'
      );
    }
    throw new Error('Could not save your booking right now. Please try again in a moment.');
  }

  return record;
}

export async function syncDonationToSupabase(firebaseId, donation) {
  if (!supabase) return;
  try {
    const expiresIso =
      donation.expiresAt && typeof donation.expiresAt.toDate === 'function'
        ? donation.expiresAt.toDate().toISOString()
        : new Date().toISOString();

    const { error } = await supabase.from('donations').insert([
      {
        external_id: String(firebaseId || '').slice(0, 128),
        donor_name: String(donation.donorName || '').slice(0, 120),
        title: String(donation.title || '').slice(0, 120),
        category: String(donation.category || 'cooked_meal').slice(0, 40),
        diet_type: String(donation.dietType || 'veg').slice(0, 20),
        quantity: Number(donation.quantity || 1),
        unit: String(donation.unit || 'servings').slice(0, 20),
        description: String(donation.description || '').slice(0, 600),
        address: String(donation.address || '').slice(0, 240),
        phone: String(donation.phone || '').slice(0, 24),
        expires_at: expiresIso,
        status: String(donation.status || 'available').slice(0, 20),
      },
    ]);
    if (error) {
      console.warn('Supabase donation sync skipped:', error.code || error.message);
    }
  } catch (err) {
    console.warn('Supabase donation sync error:', err?.message || err);
  }
}

export async function syncClaimToSupabase(donation, ngoProfile) {
  if (!supabase) return;
  try {
    const { error } = await supabase.from('pickup_bookings').insert([
      {
        full_name: String(ngoProfile?.name || 'NGO Volunteer').slice(0, 100),
        email: String(ngoProfile?.email || 'ngo@foodbridge.org').slice(0, 160),
        phone: String(ngoProfile?.phone || donation.phone || '0000000000').slice(0, 24),
        organization: String(ngoProfile?.orgName || ngoProfile?.name || 'Partner NGO').slice(0, 120),
        role: 'ngo',
        food_type: String(donation.category || 'cooked_meal').slice(0, 60),
        estimated_servings: Math.max(1, Math.min(10000, Math.round(Number(donation.quantity || 1)))),
        pickup_address: String(donation.address || 'Donor location').slice(0, 240),
        pickup_datetime: new Date().toISOString(),
        notes: `Claimed live donation "${String(donation.title || '').slice(0, 120)}" from ${String(donation.donorName || '').slice(0, 120)}`,
        status: 'claimed',
      },
    ]);
    if (error) {
      console.warn('Supabase claim sync skipped:', error.code || error.message);
    }
  } catch (err) {
    console.warn('Supabase claim sync error:', err?.message || err);
  }
}

// ============================================================================
// 2. Authenticated Admin Operations (Protected by Supabase RLS)
// ============================================================================

export async function signInSupabaseAdmin(email, password) {
  if (!supabaseAdmin) throw new Error('Supabase is not configured.');
  const { data, error } = await supabaseAdmin.auth.signInWithPassword({
    email: String(email || '').trim().toLowerCase(),
    password: String(password || ''),
  });
  if (error) throw new Error(error.message || 'Supabase admin login failed.');
  return data.user;
}

export async function signUpSupabaseAdmin(email, password) {
  if (!supabaseAdmin) throw new Error('Supabase is not configured.');
  const { data, error } = await supabaseAdmin.auth.signUp({
    email: String(email || '').trim().toLowerCase(),
    password: String(password || ''),
  });
  if (error) throw new Error(error.message || 'Could not create Supabase admin account.');
  return data;
}

export async function signOutSupabaseAdmin() {
  if (!supabaseAdmin) return;
  await supabaseAdmin.auth.signOut();
}

export async function fetchAllSupabaseBookings() {
  if (!supabaseAdmin) throw new Error('Supabase is not configured.');
  const { data, error } = await supabaseAdmin
    .from('pickup_bookings')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) {
    throw new Error(formatAdminSupabaseError(error, 'pickup_bookings'));
  }
  return data || [];
}

export async function updateSupabaseBooking(id, updates) {
  if (!supabaseAdmin) throw new Error('Supabase is not configured.');
  const clean = {};
  if (updates.full_name !== undefined) clean.full_name = String(updates.full_name).trim().slice(0, 100);
  if (updates.organization !== undefined) clean.organization = String(updates.organization).trim().slice(0, 120);
  if (updates.phone !== undefined) clean.phone = String(updates.phone).trim().slice(0, 24);
  if (updates.food_type !== undefined) clean.food_type = String(updates.food_type).trim().slice(0, 60);
  if (updates.estimated_servings !== undefined) {
    clean.estimated_servings = Math.max(1, Math.min(10000, Math.round(Number(updates.estimated_servings))));
  }
  if (updates.pickup_address !== undefined) clean.pickup_address = String(updates.pickup_address).trim().slice(0, 240);
  if (updates.pickup_datetime !== undefined) clean.pickup_datetime = updates.pickup_datetime;
  if (updates.notes !== undefined) clean.notes = String(updates.notes).trim().slice(0, 600);
  if (updates.status !== undefined) clean.status = String(updates.status).trim().slice(0, 24);

  const { data, error } = await supabaseAdmin
    .from('pickup_bookings')
    .update(clean)
    .eq('id', id)
    .select()
    .single();
  if (error) {
    throw new Error(formatAdminSupabaseError(error, 'pickup_bookings'));
  }
  return data;
}

export async function deleteSupabaseBooking(id) {
  if (!supabaseAdmin) throw new Error('Supabase is not configured.');
  const { error } = await supabaseAdmin.from('pickup_bookings').delete().eq('id', id);
  if (error) {
    throw new Error(formatAdminSupabaseError(error, 'pickup_bookings'));
  }
}

export async function fetchAllSupabaseDonations() {
  if (!supabaseAdmin) throw new Error('Supabase is not configured.');
  const { data, error } = await supabaseAdmin
    .from('donations')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) {
    throw new Error(formatAdminSupabaseError(error, 'donations'));
  }
  return data || [];
}

export async function updateSupabaseDonation(id, updates) {
  if (!supabaseAdmin) throw new Error('Supabase is not configured.');
  const clean = {};
  if (updates.title !== undefined) clean.title = String(updates.title).trim().slice(0, 120);
  if (updates.donor_name !== undefined) clean.donor_name = String(updates.donor_name).trim().slice(0, 120);
  if (updates.category !== undefined) clean.category = String(updates.category).trim().slice(0, 40);
  if (updates.diet_type !== undefined) clean.diet_type = String(updates.diet_type).trim().slice(0, 20);
  if (updates.quantity !== undefined) {
    clean.quantity = Math.max(0.5, Math.min(10000, Number(updates.quantity)));
  }
  if (updates.unit !== undefined) clean.unit = String(updates.unit).trim().slice(0, 20);
  if (updates.address !== undefined) clean.address = String(updates.address).trim().slice(0, 240);
  if (updates.phone !== undefined) clean.phone = String(updates.phone).trim().slice(0, 24);
  if (updates.description !== undefined) clean.description = String(updates.description).trim().slice(0, 600);
  if (updates.expires_at !== undefined) clean.expires_at = updates.expires_at;
  if (updates.status !== undefined) clean.status = String(updates.status).trim().slice(0, 24);

  const { data, error } = await supabaseAdmin
    .from('donations')
    .update(clean)
    .eq('id', id)
    .select()
    .single();
  if (error) {
    throw new Error(formatAdminSupabaseError(error, 'donations'));
  }
  return data;
}

export async function deleteSupabaseDonation(id) {
  if (!supabaseAdmin) throw new Error('Supabase is not configured.');
  const { error } = await supabaseAdmin.from('donations').delete().eq('id', id);
  if (error) {
    throw new Error(formatAdminSupabaseError(error, 'donations'));
  }
}

function formatAdminSupabaseError(error, tableName) {
  if (error.code === '42501') {
    return `Admin permissions for ${tableName} are not applied yet. Run the updated supabase-schema.sql in your Supabase SQL Editor and sign in with your admin email.`;
  }
  if (error.code === '42P01') {
    return `Table ${tableName} does not exist yet. Run supabase-schema.sql in your Supabase SQL Editor.`;
  }
  return error.message || `Operation failed on ${tableName}.`;
}
