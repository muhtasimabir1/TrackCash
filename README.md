# SMS Forwarder Service - Money Received Tracker

This service forwards SMS from your device, stores them in a database, and automatically tracks all bKash/nagad money you receive.

## Features

✅ **SMS Forwarding** - Store all incoming SMS messages  
✅ **Money Tracking** - Automatically track all bKash/nagad money received  
✅ **Transaction Validation** - Smart validation with balance verification and confidence scoring  
✅ **Fraud Detection** - Auto-classify transactions as verified/flagged/rejected  
✅ **Dashboard UI** - Beautiful web interface to view received money with validation status  
✅ **REST API** - Full API access to SMS and transaction data  

## API Endpoints

### SMS Endpoints

#### 1. Forward SMS (POST)
```
POST /api/sms
```

**Request Body:**
```json
{
  "phone": "+8801712345678",
  "message": "You have received Tk 1.05 from 01616676789. Fee Tk 0.00. Balance Tk 11.70. TrxID CJE09LHN7I at 14/10/2025 00:47",
  "timestamp": "2025-10-13T10:30:00Z",
  "deviceId": "device123"
}
```

**Response:**
```json
{
  "success": true,
  "smsId": 1,
  "transactionId": 1,
  "parsed": true,
  "message": "SMS saved and money received tracked"
}
```

#### 2. Get All SMS (GET)
```
GET /api/sms?limit=100&offset=0
```

#### 3. Get Specific SMS (GET)
```
GET /api/sms/:id
```

### Transaction Endpoints

#### 1. Get All Transactions (GET)
```
GET /api/transactions?limit=100&offset=0
```

**Response:**
```json
{
  "success": true,
  "total": 1,
  "transactions": [
    {
      "id": 1,
      "type": "received",
      "amount": 1.05,
      "phone": "01616676789",
      "balance": 11.70,
      "trxID": "CJE09LHN7I",
      "date": "14/10/2025 00:47",
      "fee": 0,
      "source": "bKash"
    }
  ]
}
```

#### 2. Get Specific Transaction (GET)
```
GET /api/transactions/:id
```

#### 3. Manual Review Transaction (PATCH) - Requires API Key
```
PATCH /api/transactions/:id/review
Headers: X-API-Key: your-review-api-key
```

**Request Body:**
```json
{
  "status": "verified",
  "notes": "Manually reviewed and approved"
}
```

**Status Options:** `verified`, `flagged`, `rejected`

**Environment Variable:** Set `REVIEW_API_KEY` for authentication

## Transaction Validation System

Every transaction is automatically validated with the following checks:

### ✅ Balance Verification
- Calculates expected balance from previous verified transaction
- Compares with actual balance (±2% tolerance)
- Flags transactions with large discrepancies

### ⏱️ Timestamp Validation
- Ensures transactions are in chronological order
- Flags transactions with excessive time gaps (>72 hours)

### 📱 Phone Number Validation
- Validates phone number format (digits only, 10-15 characters)
- Checks for Bangladeshi mobile format (starts with 0, 11 digits)

### 💰 Fee Calculation
- Learns fee patterns from historical data
- Detects unusual fee amounts

### 📊 Confidence Scoring
Weighted factors:
- Balance match: 35%
- Timestamp order: 20%
- Phone validation: 20%
- Parsing quality: 15%
- Amount validity: 10%

### 🎯 Auto-Classification
- ✅ **Verified** (≥80% confidence) - Auto-approved
- ⚠️ **Flagged** (50-79% confidence) - Needs manual review
- 🔄 **Pending** (Queued) - Waiting for reordering
- ❌ **Rejected** (<50% confidence) - Likely fake/error

## Queue-Based Reordering System

Handles out-of-order SMS delivery automatically:

### How It Works:
1. **Balance Mismatch Detection**: If new transaction doesn't match expected balance (±2% tolerance), it's queued
2. **30-Second Grace Window**: Queued transactions wait for missing SMS to arrive
3. **Timestamp-Based Reordering**: All queued transactions sorted by actual transaction time
4. **Auto-Validation**: Re-validates in correct order once all transactions received
5. **Auto-Rejection**: Transactions still invalid after 30 seconds are rejected

### Benefits:
- ✅ Handles network delays automatically
- ✅ Correctly orders simultaneous transactions
- ✅ No manual intervention needed
- ✅ False rejections minimized

### Example Scenario:
```
Network delay causes SMS #3 to arrive first:
1. SMS #3 arrives → Balance mismatch → Queued (30s timer starts)
2. SMS #1 arrives → Triggers queue processing
3. SMS #2 arrives → Triggers queue processing
4. System sorts: #1, #2, #3 by timestamp
5. Re-validates in order → All verified ✅
```

## What Gets Tracked

The system only tracks **money you receive**:
- ✅ **Received Money** - Automatically tracks when you receive money from another bKash/nagad number
- ✅ **Sender Details** - Extracts sender phone number, amount, balance, TrxID, date, and fee
- ❌ **Sent/Payment/Cashout** - These transaction types are ignored

## How to Use

1. Install an SMS forwarder app on your Android device
2. Configure the app to forward to: `POST https://your-replit-url/api/sms`
3. When you receive money, it's automatically tracked
4. View your data at:
   - SMS Dashboard: `https://your-replit-url/`
   - Money Received: `https://your-replit-url/transactions.html`

## Database Schema

### SMS Messages
```sql
CREATE TABLE sms_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  message TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  deviceId TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
)
```

### Transactions
```sql
CREATE TABLE transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sms_id INTEGER,
  type TEXT NOT NULL,
  amount REAL NOT NULL,
  phone TEXT NOT NULL,
  balance REAL NOT NULL,
  trxID TEXT NOT NULL,
  date TEXT NOT NULL,
  fee REAL DEFAULT 0,
  source TEXT DEFAULT 'bKash',
  status TEXT DEFAULT 'verified',
  confidence_score REAL DEFAULT 100,
  validation_notes TEXT,
  expected_balance REAL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (sms_id) REFERENCES sms_messages(id)
)
```
