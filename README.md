# FoodBridge — Real-Time Surplus Food Rescue Platform

FoodBridge connects food donors (restaurants, caterers, hostels, bakeries, and event kitchens) with verified NGOs who claim and collect surplus food in real time.

## Features

- **Landing Page (`index.html`)**: Sticky glassmorphism navbar, dual-CTA hero, real-time Firestore Live Impact Counter (`mealsSaved`, `donationsPosted`, `activeNgos`, `kgRescued`), 3-step workflow, partner stories, FAQ accordion, and accessible Login / Sign-Up / Forgot Password / Google Sign-In modal.
- **Role-Based Authentication (`js/auth.js`)**: Firebase Auth (Email/Password + Google Sign-In) with Firestore user profiles (`users/{uid}`), strict route guards, automatic role routing (`donor.html` vs `ngo.html`), and global logout.
- **Donor Dashboard (`donor.html` + `js/donor.js`)**: Post Surplus Food form with prefilled address/phone, real-time "My Postings" tracker (`onSnapshot`), status filters, edit/delete while available, and "Mark as Picked Up" with atomic global impact increments.
- **NGO Live Feed (`ngo.html` + `js/ngo.js`)**: Real-time available food grid (`onSnapshot`), keyword search, category & diet filters, sort by newest or expiring soonest, live 1-second expiry countdowns, race-condition-safe transactional "Claim Pickup" (`runTransaction`), and "My Claims" tab with direct donor contact info.
- **Responsive & Accessible Design (`css/style.css`)**: Mobile-first layout, CSS variable design tokens, Light & Dark modes, skeleton loaders, toast notifications, and XSS-safe DOM rendering (`textContent`).

## Folder Structure

```text
food-bridge-vtu/
├── index.html              # Landing page, Live Impact Counter, Auth modal
├── donor.html              # Donor Dashboard: post surplus & track pickups
├── ngo.html                # NGO Live Feed: real-time cards, Claim Pickup & My Claims
├── css/
│   └── style.css           # Design tokens, dark mode, responsive cards & badges
├── js/
│   ├── firebase-config.js  # Firebase v10 CDN initialization & shared helpers
│   ├── auth.js             # Auth, role routing, route guards & landing controller
│   ├── donor.js            # Donor posting, editing, deleting & pickup confirmation
│   ├── ngo.js              # NGO live feed, countdowns & transactional claiming
│   └── seed.js             # Optional manual sample data seeder
├── firestore.rules         # Hardened Firestore Security Rules
├── firestore.indexes.json  # Recommended composite indexes
└── README.md
```

## Firestore Data Model

- **`users/{uid}`**: `{ uid, name, email, phone, city, address, role ("donor" | "ngo"), orgName, orgType, regNo, createdAt, updatedAt }`
- **`donations/{donationId}`**: `{ donorId, donorName, title, category, dietType, quantity, unit, description, address, expiresAt, phone, imageUrl, status ("available" | "claimed" | "picked_up" | "expired"), claimedBy, claimedByName, claimedAt, pickedUpAt, createdAt, updatedAt }`
- **`stats/global`**: `{ mealsSaved, donationsPosted, activeNgos, kgRescued, updatedAt }`

## Setup Guide (Standalone / Firebase Hosting)

1. **Create a Firebase Project**: Visit [Firebase Console](https://console.firebase.google.com/), create a project, and register a Web App (`</>`).
2. **Enable Authentication**: Open **Authentication -> Sign-in method** and enable **Email/Password** (and optionally **Google**).
3. **Create Cloud Firestore**: Open **Firestore Database -> Create database**, select your region, and paste the rules from `firestore.rules` under the **Rules** tab.
4. **Configure `js/firebase-config.js`**: Replace the placeholder values in `MANUAL_FIREBASE_CONFIG` with your project's `apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, and `appId`.
5. **Run Locally**: Open the folder with VS Code Live Server (`http://127.0.0.1:5500`) or `npx serve .` (no build step required).
6. **Deploy to Firebase Hosting**:
   ```bash
   npm install -g firebase-tools
   firebase login
   firebase init hosting firestore
   firebase deploy
   ```

## Screenshots

- *Landing Page*: Hero banner, Live Impact Counter band, and 3-step rescue workflow.
- *Donor Dashboard*: Post Surplus Food form paired with real-time postings and pickup confirmation.
- *NGO Live Feed*: Filterable real-time food cards with live expiry countdowns and transactional claims.
