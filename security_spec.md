# FoodBridge Security Specification (Phase 0: Payload-First TDD)

## 1. Data Invariants

1. **Identity Isolation (`users/{userId}`)**: A user profile contains PII (`email`, `phone`, `address`). Only the authenticated owner (`request.auth.uid == userId`) may read (`get`) or update their profile. Collection `list` on `/users` is strictly denied.
2. **Role Immutability**: Once a user registers as `donor` or `ngo`, they cannot change their `role`, `uid`, `email`, or `createdAt` fields.
3. **Donor-Only Donation Creation**: Only a verified user whose `users/{uid}.role == 'donor'` may create documents in `/donations`, and `donorId` MUST equal `request.auth.uid`, with `status == 'available'` and all claim/pickup fields set to `null`.
4. **Transactional NGO Claiming**: Only a verified user whose `users/{uid}.role == 'ngo'` may claim a donation, and ONLY when `existing().status == 'available'` and `existing().claimedBy == null`. They may only mutate `['status', 'claimedBy', 'claimedByName', 'claimedAt', 'updatedAt']`, setting `claimedBy == request.auth.uid` and `status == 'claimed'`.
5. **Terminal State Locking**: Once a donation reaches `status == 'picked_up'`, NO subsequent updates or deletes are permitted.
6. **Donor-Only Pickup Confirmation & Editing**: Only the owning donor (`existing().donorId == request.auth.uid`) may edit or delete an `available` donation, or transition a `claimed` donation to `picked_up`.
7. **Secure List Queries**: No blanket `allow list: if isSignedIn();`. Listing `/donations` requires `existing().donorId == request.auth.uid || existing().claimedBy == request.auth.uid || (existing().status == 'available' && isUserRole('ngo'))`.
8. **Global Impact Counters (`/stats/global`)**: Public `get` is permitted exclusively on `/stats/global` (zero PII). `list` and `delete` are denied. Updates require verified auth, strict key checks, and bounded non-negative monotonic increments.
9. **Temporal & Volumetric Integrity**: All `createdAt`, `updatedAt`, `claimedAt`, `pickedUpAt` timestamps MUST equal `request.time`. Every string field has explicit `.size()` bounds; every document ID is validated with `isValidId()`.

---

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Vector | Target Path | Adversarial Payload / Action | Expected Result |
|---|---------------|-------------|------------------------------|-----------------|
| 1 | **Identity Spoofing on Donation Create** | `/donations/don_1` | Donor A creates doc with `donorId: "donor_B"` | `PERMISSION_DENIED` |
| 2 | **Role Escalation / Self-Switch** | `/users/donor_A` | Donor A updates `{ role: "ngo", updatedAt: serverTimestamp() }` | `PERMISSION_DENIED` |
| 3 | **Shadow Field Injection (Ghost Field)** | `/donations/don_2` | Donor A creates valid donation plus `isFeatured: true` | `PERMISSION_DENIED` |
| 4 | **NGO Creating a Donation** | `/donations/don_3` | NGO user attempts `create` on `/donations` | `PERMISSION_DENIED` |
| 5 | **Double-Claim / Claim Hijack** | `/donations/don_claimed` | NGO B attempts to claim a donation already `status: "claimed"` by NGO A | `PERMISSION_DENIED` |
| 6 | **State Shortcutting (Available -> Picked Up)** | `/donations/don_avail` | Donor A sets `status: "picked_up"` directly from `status: "available"` | `PERMISSION_DENIED` |
| 7 | **Terminal State Mutation** | `/donations/don_picked` | Donor A tries to revert `status: "picked_up"` back to `"available"` | `PERMISSION_DENIED` |
| 8 | **PII Blanket Read (Other User Profile)** | `/users/donor_A` | NGO B attempts `get` on `/users/donor_A` | `PERMISSION_DENIED` |
| 9 | **Blanket Donation Scraping by Donor** | `/donations` | Donor A runs unscoped `list` query without `where('donorId', '==', uid)` | `PERMISSION_DENIED` |
| 10 | **Resource / ID Poisoning** | `/donations/bad$id!...200chars` | Donor A creates doc with 200-char invalid ID or 2000-char title | `PERMISSION_DENIED` |
| 11 | **Client-Forged Timestamp** | `/donations/don_4` | Donor A sets `createdAt: Timestamp(2020-01-01)` instead of `request.time` | `PERMISSION_DENIED` |
| 12 | **Value Poisoning on NGO Claim** | `/donations/don_avail` | NGO A claims donation while also altering `quantity: 9999` or `address` | `PERMISSION_DENIED` |
