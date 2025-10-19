const Database = require('better-sqlite3');
const path = require('path');

const dbPath = path.join(__dirname, 'sms_data.db');
const db = new Database(dbPath);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    api_key TEXT UNIQUE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_login DATETIME
  )
`);

// Check if api_key column exists, if not add it
try {
  const userTableInfo = db.prepare("PRAGMA table_info(users)").all();
  const hasApiKey = userTableInfo.some(col => col.name === 'api_key');
  
  if (!hasApiKey) {
    console.log('Adding api_key column to users table...');
    // SQLite can't add UNIQUE constraint via ALTER TABLE, so add column without UNIQUE
    db.exec(`ALTER TABLE users ADD COLUMN api_key TEXT`);
    console.log('✅ api_key column added to users table');
    
    // Create unique index separately
    try {
      db.exec(`CREATE UNIQUE INDEX idx_users_api_key ON users(api_key)`);
      console.log('✅ Unique index created for api_key');
    } catch (indexError) {
      // Index might already exist
      console.log('Index creation skipped:', indexError.message);
    }
  }
} catch (e) {
  console.log('Error checking/adding api_key column:', e.message);
}

// Function to generate unique API key
function generateApiKey() {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let key = '';
  for (let i = 0; i < 32; i++) {
    key += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return key;
}

// Generate API keys for existing users without one
try {
  const usersWithoutKey = db.prepare("SELECT id FROM users WHERE api_key IS NULL").all();
  if (usersWithoutKey.length > 0) {
    console.log(`Generating API keys for ${usersWithoutKey.length} existing users...`);
    const updateStmt = db.prepare("UPDATE users SET api_key = ? WHERE id = ?");
    
    for (const user of usersWithoutKey) {
      let apiKey;
      let unique = false;
      while (!unique) {
        apiKey = generateApiKey();
        const existing = db.prepare("SELECT id FROM users WHERE api_key = ?").get(apiKey);
        if (!existing) unique = true;
      }
      updateStmt.run(apiKey, user.id);
    }
    console.log('✅ API keys generated for existing users');
  }
} catch (e) {
  console.log('Error generating API keys:', e.message);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS sms_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    phone TEXT NOT NULL,
    message TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    deviceId TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS transactions (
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
`);

// Recreate daily_balances table without UNIQUE constraint on date
try {
  // Check if old table exists with UNIQUE constraint
  const tableInfo = db.prepare("PRAGMA table_info(daily_balances)").all();
  const hasRecordNumber = tableInfo.some(col => col.name === 'record_number');
  
  if (!hasRecordNumber) {
    // Old schema - needs migration
    db.exec(`
      CREATE TABLE IF NOT EXISTS daily_balances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT NOT NULL UNIQUE,
        starting_balance REAL NOT NULL,
        notes TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);
  } else {
    // Check if date has UNIQUE constraint
    const indexes = db.prepare("PRAGMA index_list(daily_balances)").all();
    const hasDateUniqueIndex = indexes.some(idx => idx.name.includes('date'));
    
    if (hasDateUniqueIndex) {
      console.log('Migrating daily_balances table to remove UNIQUE constraint on date...');
      
      // Create new table without UNIQUE on date
      db.exec(`
        CREATE TABLE daily_balances_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          record_number INTEGER UNIQUE,
          date TEXT NOT NULL,
          starting_balance REAL NOT NULL,
          notes TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      
      // Copy data
      db.exec(`
        INSERT INTO daily_balances_new (id, record_number, date, starting_balance, notes, created_at)
        SELECT id, record_number, date, starting_balance, notes, created_at FROM daily_balances
      `);
      
      // Drop old table and rename new one
      db.exec(`DROP TABLE daily_balances`);
      db.exec(`ALTER TABLE daily_balances_new RENAME TO daily_balances`);
      
      console.log('✅ Table migration completed - date UNIQUE constraint removed');
    } else {
      // Already has correct schema
      db.exec(`
        CREATE TABLE IF NOT EXISTS daily_balances (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          record_number INTEGER UNIQUE,
          date TEXT NOT NULL,
          starting_balance REAL NOT NULL,
          notes TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
    }
  }
} catch (e) {
  console.log('Creating daily_balances table with record_number...');
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_balances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record_number INTEGER UNIQUE,
      date TEXT NOT NULL,
      starting_balance REAL NOT NULL,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

// Add validation columns to existing transactions table (migration)
try {
  db.exec(`ALTER TABLE transactions ADD COLUMN status TEXT DEFAULT 'verified'`);
} catch (e) {
  // Column already exists
}
try {
  db.exec(`ALTER TABLE transactions ADD COLUMN confidence_score REAL DEFAULT 100`);
} catch (e) {
  // Column already exists
}
try {
  db.exec(`ALTER TABLE transactions ADD COLUMN validation_notes TEXT`);
} catch (e) {
  // Column already exists
}
try {
  db.exec(`ALTER TABLE transactions ADD COLUMN expected_balance REAL`);
} catch (e) {
  // Column already exists
}
try {
  db.exec(`ALTER TABLE transactions ADD COLUMN queued_at DATETIME`);
} catch (e) {
  // Column already exists
}
try {
  db.exec(`ALTER TABLE transactions ADD COLUMN queue_status TEXT`);
} catch (e) {
  // Column already exists
}
try {
  db.exec(`ALTER TABLE transactions ADD COLUMN manual_entry INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists
}

// Add user_id column to transactions table
try {
  db.exec(`ALTER TABLE transactions ADD COLUMN user_id INTEGER`);
  console.log('✅ Added user_id column to transactions table');
} catch (e) {
  // Column already exists
}

// Add user_id column to daily_balances table
try {
  db.exec(`ALTER TABLE daily_balances ADD COLUMN user_id INTEGER`);
  console.log('✅ Added user_id column to daily_balances table');
} catch (e) {
  // Column already exists
}

// Add user_id column to sms_messages table
try {
  db.exec(`ALTER TABLE sms_messages ADD COLUMN user_id INTEGER`);
  console.log('✅ Added user_id column to sms_messages table');
} catch (e) {
  // Column already exists
}

// Add record_number column to transactions table
try {
  db.exec(`ALTER TABLE transactions ADD COLUMN record_number INTEGER`);
  console.log('✅ Added record_number column to transactions table');
} catch (e) {
  // Column already exists
}

// Migrate existing transactions to assign them to records based on date
try {
  const unmappedTransactions = db.prepare('SELECT id, date FROM transactions WHERE record_number IS NULL').all();
  
  if (unmappedTransactions.length > 0) {
    console.log(`📦 Migrating ${unmappedTransactions.length} transactions to records...`);
    
    const updateStmt = db.prepare('UPDATE transactions SET record_number = ? WHERE id = ?');
    const allRecords = db.prepare('SELECT record_number, date FROM daily_balances ORDER BY date ASC').all();
    
    let migrated = 0;
    for (const transaction of unmappedTransactions) {
      try {
        const txDate = transaction.date ? new Date(transaction.date).toISOString().split('T')[0] : null;
        
        if (!txDate) continue;
        
        // Find the record for this transaction's date
        const matchingRecord = allRecords.find(r => r.date === txDate);
        
        if (matchingRecord) {
          updateStmt.run(matchingRecord.record_number, transaction.id);
          migrated++;
        }
      } catch (dateError) {
        console.warn(`Skipping transaction ${transaction.id} due to invalid date: ${transaction.date}`);
      }
    }
    
    console.log(`✅ Migrated ${migrated} transactions to their respective records`);
  }
} catch (e) {
  console.error('Error migrating transactions:', e.message);
}

// Add record_number column to daily_balances table
try {
  db.exec(`ALTER TABLE daily_balances ADD COLUMN record_number INTEGER`);
} catch (e) {
  // Column already exists
}

// Migrate existing data: assign record numbers to existing daily_balances
try {
  const existingRecords = db.prepare('SELECT id FROM daily_balances WHERE record_number IS NULL ORDER BY date ASC').all();
  if (existingRecords.length > 0) {
    const updateStmt = db.prepare('UPDATE daily_balances SET record_number = ? WHERE id = ?');
    existingRecords.forEach((record, index) => {
      updateStmt.run(index + 1, record.id);
    });
    console.log(`Migrated ${existingRecords.length} existing daily balance records to record-based system`);
  }
} catch (e) {
  console.error('Error migrating record numbers:', e);
}

function saveSMS(smsData, userId = null) {
  const stmt = db.prepare(`
    INSERT INTO sms_messages (phone, message, timestamp, deviceId, user_id)
    VALUES (@phone, @message, @timestamp, @deviceId, @user_id)
  `);

  const result = stmt.run({...smsData, user_id: userId});
  return result.lastInsertRowid;
}

function getAllSMS(limit = 100, offset = 0, userId = null) {
  let query = `
    SELECT id, phone, message, timestamp as received_at, deviceId, created_at, user_id FROM sms_messages
  `;
  const params = [];
  
  if (userId) {
    query += ` WHERE user_id = ?`;
    params.push(userId);
  }
  
  query += ` ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  params.push(limit, offset);
  
  const stmt = db.prepare(query);
  return stmt.all(...params);
}

function getSMSById(id, userId = null) {
  let query = 'SELECT * FROM sms_messages WHERE id = ?';
  const params = [id];
  
  if (userId) {
    query += ' AND user_id = ?';
    params.push(userId);
  }
  
  const stmt = db.prepare(query);
  return stmt.get(...params);
}

function getSMSCount(userId = null) {
  let query = 'SELECT COUNT(*) as count FROM sms_messages';
  const params = [];
  
  if (userId) {
    query += ' WHERE user_id = ?';
    params.push(userId);
  }
  
  const stmt = db.prepare(query);
  const result = params.length > 0 ? stmt.get(...params) : stmt.get();
  return result.count;
}

function saveTransaction(transactionData) {
  const stmt = db.prepare(`
    INSERT INTO transactions (sms_id, type, amount, phone, balance, trxID, date, fee, source, status, confidence_score, validation_notes, expected_balance, queued_at, queue_status, record_number, manual_entry, user_id)
    VALUES (@sms_id, @type, @amount, @phone, @balance, @trxID, @date, @fee, @source, @status, @confidence_score, @validation_notes, @expected_balance, @queued_at, @queue_status, @record_number, @manual_entry, @user_id)
  `);

  const result = stmt.run(transactionData);
  return result.lastInsertRowid;
}

function getAllTransactions(limit = 100, offset = 0, userId = null) {
  let query = `
    SELECT t.*, s.message as original_message, s.deviceId 
    FROM transactions t
    LEFT JOIN sms_messages s ON t.sms_id = s.id
  `;
  
  const params = [];
  if (userId) {
    query += ` WHERE t.user_id = ?`;
    params.push(userId);
  }
  
  query += ` ORDER BY t.created_at DESC LIMIT ? OFFSET ?`;
  params.push(limit, offset);
  
  const stmt = db.prepare(query);
  return stmt.all(...params);
}

function getTransactionById(id, userId = null) {
  let query = `
    SELECT t.*, s.message as original_message, s.deviceId 
    FROM transactions t
    LEFT JOIN sms_messages s ON t.sms_id = s.id
    WHERE t.id = ?
  `;
  const params = [id];
  
  if (userId) {
    query += ` AND t.user_id = ?`;
    params.push(userId);
  }
  
  const stmt = db.prepare(query);
  return stmt.get(...params);
}

function getTransactionCount(userId = null) {
  let query = 'SELECT COUNT(*) as count FROM transactions';
  const params = [];
  
  if (userId) {
    query += ' WHERE user_id = ?';
    params.push(userId);
  }
  
  const stmt = db.prepare(query);
  const result = params.length > 0 ? stmt.get(...params) : stmt.get();
  return result.count;
}

function getLastVerifiedTransaction() {
  const stmt = db.prepare(`
    SELECT * FROM transactions 
    WHERE status = 'verified' 
    ORDER BY created_at DESC 
    LIMIT 1
  `);
  return stmt.get();
}

function updateTransactionStatus(id, status, notes = null) {
  const stmt = db.prepare(`
    UPDATE transactions 
    SET status = ?, validation_notes = ?
    WHERE id = ?
  `);
  return stmt.run(status, notes, id);
}

function getQueuedTransactions() {
  const stmt = db.prepare(`
    SELECT * FROM transactions 
    WHERE queue_status = 'pending_validation'
    ORDER BY date ASC
  `);
  return stmt.all();
}

function updateQueueStatus(id, queueStatus) {
  const stmt = db.prepare(`
    UPDATE transactions 
    SET queue_status = ?
    WHERE id = ?
  `);
  return stmt.run(queueStatus, id);
}

function getExpiredQueuedTransactions(timeoutSeconds = 30) {
  const stmt = db.prepare(`
    SELECT * FROM transactions 
    WHERE queue_status = 'pending_validation'
    AND datetime(queued_at, '+${timeoutSeconds} seconds') < datetime('now')
  `);
  return stmt.all();
}

function updateTransaction(id, updates) {
  const fields = Object.keys(updates).map(key => `${key} = @${key}`).join(', ');
  const stmt = db.prepare(`
    UPDATE transactions 
    SET ${fields}
    WHERE id = @id
  `);
  return stmt.run({ ...updates, id });
}

function setDailyBalance(date, startingBalance, notes = null, userId = null) {
  // Check if record exists for this date and user
  let query = 'SELECT id, record_number FROM daily_balances WHERE date = ?';
  const params = [date];
  
  if (userId) {
    query += ' AND user_id = ?';
    params.push(userId);
  }
  
  const existingRecord = db.prepare(query).get(...params);
  
  if (existingRecord) {
    // Update existing record for this user
    let updateQuery = `
      UPDATE daily_balances 
      SET starting_balance = ?, notes = ?
      WHERE date = ?
    `;
    const updateParams = [startingBalance, notes, date];
    
    if (userId) {
      updateQuery += ' AND user_id = ?';
      updateParams.push(userId);
    }
    
    const stmt = db.prepare(updateQuery);
    return stmt.run(...updateParams);
  } else {
    // Create new record with user_id
    return createRecord(date, startingBalance, notes, userId);
  }
}

function getDailyBalance(date, userId = null) {
  let query = `
    SELECT * FROM daily_balances 
    WHERE date = ?
  `;
  const params = [date];
  
  if (userId) {
    query += ' AND user_id = ?';
    params.push(userId);
  }
  
  const stmt = db.prepare(query);
  return stmt.get(...params);
}

function getAllDailyBalances(userId = null) {
  let query = `
    SELECT * FROM daily_balances
  `;
  const params = [];
  
  if (userId) {
    query += ' WHERE user_id = ?';
    params.push(userId);
  }
  
  query += ' ORDER BY date DESC';
  
  const stmt = db.prepare(query);
  return params.length > 0 ? stmt.all(...params) : stmt.all();
}

function getTransactionsByDate(date, userId = null) {
  let query = `
    SELECT t.*, s.message as original_message, s.deviceId 
    FROM transactions t
    LEFT JOIN sms_messages s ON t.sms_id = s.id
    WHERE DATE(t.date) = ?
  `;
  const params = [date];
  
  if (userId) {
    query += ' AND t.user_id = ?';
    params.push(userId);
  }
  
  query += ' ORDER BY t.date ASC';
  
  const stmt = db.prepare(query);
  return stmt.all(...params);
}

// Record-based functions
function createRecord(date, startingBalance, notes = null, userId = null) {
  // Get the next record number
  const maxRecordStmt = db.prepare('SELECT MAX(record_number) as max_num FROM daily_balances');
  const result = maxRecordStmt.get();
  const nextRecordNumber = (result.max_num || 0) + 1;
  
  const stmt = db.prepare(`
    INSERT INTO daily_balances (record_number, date, starting_balance, notes, user_id)
    VALUES (?, ?, ?, ?, ?)
  `);
  
  stmt.run(nextRecordNumber, date, startingBalance, notes, userId);
  return nextRecordNumber;
}

function getAllRecords(userId = null) {
  let query = `
    SELECT * FROM daily_balances 
  `;
  
  const params = [];
  if (userId) {
    query += ` WHERE user_id = ?`;
    params.push(userId);
  }
  
  query += ` ORDER BY record_number DESC`;
  
  const stmt = db.prepare(query);
  return params.length > 0 ? stmt.all(...params) : stmt.all();
}

function getRecordByNumber(recordNumber, userId = null) {
  let query = `
    SELECT * FROM daily_balances 
    WHERE record_number = ?
  `;
  const params = [recordNumber];
  
  if (userId) {
    query += ` AND user_id = ?`;
    params.push(userId);
  }
  
  const stmt = db.prepare(query);
  return stmt.get(...params);
}

function getLatestRecord(userId = null) {
  let query = `
    SELECT * FROM daily_balances 
  `;
  const params = [];
  
  if (userId) {
    query += ` WHERE user_id = ?`;
    params.push(userId);
  }
  
  query += ` ORDER BY record_number DESC LIMIT 1`;
  
  const stmt = db.prepare(query);
  return params.length > 0 ? stmt.get(...params) : stmt.get();
}

function getTransactionsByRecord(recordNumber) {
  const record = getRecordByNumber(recordNumber);
  if (!record) return [];
  
  const stmt = db.prepare(`
    SELECT t.*, s.message as original_message, s.deviceId 
    FROM transactions t
    LEFT JOIN sms_messages s ON t.sms_id = s.id
    WHERE t.record_number = ?
    ORDER BY t.date DESC
  `);
  return stmt.all(recordNumber);
}

function getRecordCount() {
  const stmt = db.prepare('SELECT COUNT(*) as count FROM daily_balances');
  return stmt.get().count;
}

function getTransactionByTrxID(trxID) {
  const stmt = db.prepare(`
    SELECT * FROM transactions 
    WHERE trxID = ?
    LIMIT 1
  `);
  return stmt.get(trxID);
}

// User management functions
function createUser(email, passwordHash, name) {
  // Generate unique API key
  let apiKey;
  let unique = false;
  while (!unique) {
    apiKey = generateApiKey();
    const existing = db.prepare("SELECT id FROM users WHERE api_key = ?").get(apiKey);
    if (!existing) unique = true;
  }
  
  const stmt = db.prepare(`
    INSERT INTO users (email, password_hash, name, api_key)
    VALUES (?, ?, ?, ?)
  `);
  const result = stmt.run(email, passwordHash, name, apiKey);
  return result.lastInsertRowid;
}

function getUserByEmail(email) {
  const stmt = db.prepare('SELECT * FROM users WHERE email = ?');
  return stmt.get(email);
}

function getUserById(id) {
  const stmt = db.prepare('SELECT * FROM users WHERE id = ?');
  return stmt.get(id);
}

function getUserByApiKey(apiKey) {
  const stmt = db.prepare('SELECT * FROM users WHERE api_key = ?');
  return stmt.get(apiKey);
}

function updateLastLogin(userId) {
  const stmt = db.prepare(`
    UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?
  `);
  return stmt.run(userId);
}

function getRecordsByUserId(userId) {
  const stmt = db.prepare(`
    SELECT * FROM daily_balances 
    WHERE user_id = ? 
    ORDER BY record_number DESC
  `);
  return stmt.all(userId);
}

module.exports = {
  saveSMS,
  getAllSMS,
  getSMSById,
  getSMSCount,
  saveTransaction,
  getAllTransactions,
  getTransactionById,
  getTransactionCount,
  getLastVerifiedTransaction,
  updateTransactionStatus,
  getQueuedTransactions,
  updateQueueStatus,
  getExpiredQueuedTransactions,
  updateTransaction,
  setDailyBalance,
  getDailyBalance,
  getAllDailyBalances,
  getTransactionsByDate,
  createRecord,
  getAllRecords,
  getRecordByNumber,
  getLatestRecord,
  getTransactionsByRecord,
  getRecordCount,
  getTransactionByTrxID,
  createUser,
  getUserByEmail,
  getUserById,
  getUserByApiKey,
  updateLastLogin,
  getRecordsByUserId
};
