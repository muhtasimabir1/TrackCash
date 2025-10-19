# SMS Forwarder Service - Money Received Tracker

## Overview
This project is an SMS forwarding service designed to track bKash/nagad money received. It automatically parses "You have received" SMS messages, extracts transaction details, and stores them. The primary purpose is to provide an accurate financial tracking system for received bKash/nagad funds, offering a clear dashboard view of transactions and balances. It aims to prevent data loss from server downtime and manage out-of-order SMS arrivals efficiently.

## Recent Changes
- **October 15, 2025**: Unique Webhook URL System for Multi-User SMS Forwarding (COMPLETED)
  - **🔗 Each user now has their own unique webhook URL**
  - **Problem Solved:** SMS forwarder apps can't send authentication headers, so all users were using the same URL. Server couldn't identify which user's SMS it was.
  - **Solution:** 
    - Each user gets a unique API key on registration
    - Webhook URL format: `/api/sms/webhook/{user-api-key}`
    - SMS forwarder apps POST to user's unique URL
    - Server identifies user by API key in URL (no authentication needed)
  - **Technical Implementation:**
    - Database: Added `api_key` column to users table with unique index
    - Migration: Auto-generates API keys for all existing users
    - Registration: New users get unique API key automatically
    - Backend: New `/api/sms/webhook/:apiKey` endpoint (no auth, uses URL key)
    - Backend: New `/api/auth/webhook-url` endpoint to get user's webhook URL
    - Frontend: "🔗 Webhook URL" button in navigation (Messages & Transactions pages)
    - Frontend: Modal displays webhook URL with copy-to-clipboard functionality
    - Frontend: Instructions for using webhook in SMS forwarder apps
  - **Security Features:**
    - API key is 32-character random alphanumeric string
    - Unique index prevents duplicate keys
    - Webhook validates API key before processing
    - Complete user isolation - SMS/transactions saved with correct user_id
    - Invalid API keys return 401 Unauthorized
  - **Bug Fixes:**
    - Fixed critical queue service import issue (queueTransaction not imported)
    - Webhook now properly queues unverified transactions for reprocessing
    - Fixed SMS forwarder app compatibility: extracts actual SMS from "Message:" keyword
    - Robust extraction using indexOf + substring (preserves multiple "Message:" occurrences)
    - Cleans HTML tags (<br/>) from forwarded SMS text
    - Fixed missing user_id column in transactions table (multi-user isolation bug)
    - Database migration adds user_id to transactions for proper user association
    - Fixed saveTransaction parameter bug: now uses proper object cloning to prevent mutation
    - Webhook only processes "received" transactions (per user requirements - ignores payment/cashout)
    - Fixed "Invalid Date" display on SMS cards: database returns `timestamp as received_at` for frontend compatibility
  - **Impact:** Users can now use any SMS forwarder app (SMS Forwarder, Tasker, etc.) with their unique webhook URL. Complete multi-tenant isolation maintained.

- **October 15, 2025**: Auto-Logout Bug Fix (COMPLETED)
  - **🔧 Fixed Critical Authentication Issue**
  - **Problem Solved:** Users were automatically logged out after signing in due to missing authentication check endpoint
  - **Root Cause:** Frontend pages (messages.html, transactions.html) were calling `/api/auth/check` endpoint to verify session, but this endpoint didn't exist in server.js
  - **Solution:** Added `/api/auth/check` GET endpoint that:
    - Returns `{ authenticated: true, userId }` when valid session exists
    - Returns 401 status with `{ authenticated: false }` when no session
    - Properly integrates with frontend checkAuth() flow
  - **Technical Implementation:**
    - server.js: Added new GET `/api/auth/check` endpoint after `/api/auth/me`
    - Frontend authentication flow now works correctly
    - Session persistence verified with sameSite: 'lax' cookie attribute
  - **Impact:** Users can now login successfully and stay logged in across page navigation and refreshes

- **October 14, 2025**: Reverted to Simple 2-Page Design (COMPLETED)
  - **🎯 User Preference: Restored original simple interface**
  - **Problem Solved:** User preferred the original simple 2-page design over modern dashboard with sidebar
  - **UI Changes:**
    - ✅ Removed modern dashboard with sidebar navigation
    - ✅ Restored simple horizontal navigation (Messages | Transactions)
    - ✅ Messages page: Clean SMS listing with stats, search, pagination
    - ✅ Transactions page: Integrated Records section (dropdown + New Record button)
    - ✅ Both pages have Logout button in navigation
  - **Preserved Features:**
    - ✅ Multi-user authentication and data isolation
    - ✅ Session-based authentication with CORS credentials
    - ✅ Manual transaction entry with 🖊️ indicator
    - ✅ Smart Balance Recovery and subsequent verification
    - ✅ Auto-refresh toggle and real-time updates
    - ✅ All transaction statuses (verified ✅, pending 🔄, flagged ⚠️, manual 🖊️, subsequent ✨)
  - **Files Changed:**
    - Created: messages.html (simple SMS listing page)
    - Updated: transactions.html (restored simple design with integrated Records)
    - Updated: login.html (redirects to /messages.html instead of /dashboard.html)
    - Removed: dashboard.html, records.html, sms.html (modern UI files)

- **October 14, 2025**: Multi-User SaaS Architecture Implementation (COMPLETED)
  - **✅ Full Authentication System with User Isolation**
  - **Problem Solved:** Transformed from single-user app to multi-tenant SaaS with complete data isolation
  - **Security Features:**
    - User authentication with bcrypt password hashing
    - Session-based authentication with express-session
    - All API endpoints protected with requireAuth middleware
    - Complete data isolation - users can only see their own data
    - Database queries filtered by user_id
    - All create operations associate data with current user
  - **Technical Implementation:**
    - database.js: All functions now accept userId parameter for filtering
    - server.js: All endpoints pass req.session.userId for data scoping
    - User ownership enforced on records, transactions, and SMS
    - Critical security issue resolved: proper multi-tenant isolation

## Recent Changes
- **October 14, 2025**: Manual Transaction Entry System (COMPLETED)
  - **🖊️ Users can now manually input missing transactions when SMS are missed**
  - **Problem Solved:** When server is down or SMS delivery fails, users can manually add the missing transaction to maintain accurate records
  - **Features:**
    - Orange "🖊️ Add Manual Entry" button in navigation
    - Modal form with fields: Record, Amount, Phone, Balance, TrxID, Date/Time
    - Auto-populates current record and Bangladesh Time
    - Transactions marked with `manual_entry=1` flag in database
  - **UI Indicators:**
    - 🖊️ icon for manually entered transactions
    - "(Manual)" label in transaction list
    - Statistics show manual entry count: "13 (4 🖊️)" format
    - Validation notes: "🖊️ Manually entered transaction"
  - **Technical Implementation:**
    - database.js: Added `manual_entry INTEGER DEFAULT 0` column
    - server.js: New POST `/api/transaction/manual` endpoint
    - public/transactions.html: Modal form and manual entry indicators
  - **Security Note:** Currently no authentication on manual entry endpoint (development phase)

- **October 14, 2025**: Subsequent Transaction Verification System (COMPLETED)
  - **✨ Advanced pattern detection that confirms pending transactions using verified subsequent transactions**
  - **Problem Solved:** When server misses a transaction, ALL subsequent transactions were rejected due to balance mismatch chain reaction
  - **Solution:** 
    - Validator now considers pending transactions when calculating expected balance
    - Subsequent transactions can verify using pending transaction balances
    - Queue processor detects when subsequent transactions verify and auto-confirms the pending one
  - **How it Works:**
    1. Transaction A has balance mismatch → queued as pending
    2. Transaction B arrives → uses Transaction A's pending balance → verifies ✅
    3. Transaction C arrives → uses Transaction B's verified balance → verifies ✅
    4. Queue processor sees B and C verified → confirms A with "✨ Confirmed by subsequent transactions"
  - **Validation Logic:**
    - `checkSubsequentVerification()` analyzes transactions AFTER pending one
    - Requires minimum 2 subsequent verified transactions to confirm pattern
    - Checks if subsequent balances form consistent progression
    - Auto-verifies with 100% confidence when confirmed
  - **UI Indicators:**
    - ✨ icon for transactions confirmed by subsequent verification
    - "⚠️ Using pending transaction balance (unverified)" note when validating against pending
    - Shows "Confirmed by X subsequent transactions (TrxID1, TrxID2...)" in validation notes
  - **Use Case Example:**
    - Last verified: ৳21600
    - Missing: ৳800 (server down)
    - SMS 1: ৳600 → ৳23000 (gap detected, queued) 🔄
    - SMS 2: ৳400 → ৳23400 (uses SMS 1 balance, verified) ✅
    - SMS 3: ৳1000 → ৳24400 (verified) ✅
    - Result: SMS 1 auto-confirmed "✨ Confirmed by 2 subsequent transactions - detected ৳600.00 missing amount"
  - **Technical Implementation:**
    - validator.js: Added pending transaction support in balance calculation
    - validator.js: New `checkSubsequentVerification()` function
    - queue-service.js: Enhanced queue processor with subsequent verification check
    - public/transactions.html: Added ✨ icon for subsequent-confirmed transactions

## User Preferences
- Language: English (UI and dashboards)
- Purpose: Track bKash/nagad money received via SMS forwarding
- Tracking: Only "You have received" SMS messages (ignores sent/payment/cashout)

## System Architecture
The service is built on a Node.js Express.js backend with an SQLite database. It features a robust transaction validation system with confidence scoring, a queue-based reordering system for out-of-order SMS, and a smart balance recovery mechanism for missed transactions.

**Key Features:**
- **Record-Based System:** Transactions are linked to numbered records (e.g., Record 1, 2, 3...) allowing for isolated transaction histories and balance tracking. Each record uses its own starting balance for calculations.
- **Automated Parsing & Validation:** Automatically parses "You have received" bKash/nagad SMS messages, extracts details (amount, phone, balance, TrxID, date), and validates them.
- **Manual Transaction Entry:** Users can manually input missing transactions when SMS are missed or server is down. Manual entries are marked with 🖊️ icon and tracked separately in statistics.
- **Confidence Scoring:** Transactions are assigned a confidence score based on multiple validation factors (balance, timestamp, amount).
- **Transaction Statuses:** Transactions are classified as verified (≥80% confidence), flagged (50-79%), or rejected (<50%). Duplicates are also detected and marked.
- **Queue-Based Reordering:** Handles out-of-order SMS arrivals by queuing transactions with balance mismatches and re-validating them based on actual transaction timestamps.
- **Smart Balance Recovery:** Auto-detects and recovers from missed transactions due to server downtime by analyzing balance patterns and calculating gaps.
- **Subsequent Transaction Verification:** Pending transactions with balance gaps can be auto-confirmed when subsequent transactions verify, preventing chain rejection.
- **Timezone Handling:** All displayed timestamps are in Bangladesh Time (BDT = UTC+6).
- **Dashboard UI:** Provides a clean frontend dashboard to view records, transactions, and their validation statuses. Includes an auto-refresh feature.
- **API Endpoints:** RESTful API for receiving SMS, retrieving SMS, retrieving transactions, and manual transaction review.

**Technology Stack:**
- **Backend**: Express.js
- **Database**: SQLite (using `better-sqlite3`)
- **UI/UX**: HTML/CSS/JavaScript (focused on clear, functional dashboard)

**Core Logic:**
- **Transaction Parser:** Extracts structured data from SMS messages.
- **Validator:** Assesses transaction authenticity and accuracy using expected balance, amount, and timestamp. Confidence score weights are primarily focused on balance (60%) and timestamp (30%).
- **Queue Service:** Manages pending transactions, reorders them, and re-validates after a timeout.
- **Smart Recovery System:** Detects missing transactions based on balance patterns.

## External Dependencies
- None currently integrated for core SMS forwarding or processing. Twilio integration was considered but dismissed for the current scope.