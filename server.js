const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');
const bcrypt = require('bcrypt');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const db = require('./database');
const { parseAndValidateTransaction } = require('./parser');
const { startQueueProcessor, processQueuedTransactions, queueTransaction } = require('./queue-service');

const app = express();
const PORT = 5000;

// Session configuration
app.use(session({
  store: new SQLiteStore({
    db: 'sessions.db',
    dir: __dirname
  }),
  secret: 'your-secret-key-change-in-production',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    httpOnly: true,
    secure: false, // Set to true in production with HTTPS
    sameSite: 'lax' // Allow cookie to be sent with top-level navigation
  }
}));

app.use(cors({
  origin: function(origin, callback) {
    // Allow requests with no origin (mobile apps, curl, postman)
    if (!origin) return callback(null, true);
    // Allow all origins for development
    callback(null, true);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Authentication Routes
app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, name } = req.body;
    
    if (!email || !password || !name) {
      return res.status(400).json({ error: 'Email, password, and name are required' });
    }
    
    // Check if user exists
    const existingUser = db.getUserByEmail(email);
    if (existingUser) {
      return res.status(400).json({ error: 'User already exists' });
    }
    
    // Hash password
    const saltRounds = 10;
    const passwordHash = await bcrypt.hash(password, saltRounds);
    
    // Create user
    const userId = db.createUser(email, passwordHash, name);
    
    // Log in the user
    req.session.userId = userId;
    req.session.userEmail = email;
    req.session.userName = name;
    
    res.status(201).json({ 
      success: true, 
      message: 'User registered successfully',
      user: { id: userId, email, name }
    });
  } catch (error) {
    console.error('Registration error:', error);
    res.status(500).json({ error: 'Registration failed' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    
    // Get user
    const user = db.getUserByEmail(email);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    // Verify password
    const passwordValid = await bcrypt.compare(password, user.password_hash);
    if (!passwordValid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    // Update last login
    db.updateLastLogin(user.id);
    
    // Create session
    req.session.userId = user.id;
    req.session.userEmail = user.email;
    req.session.userName = user.name;
    
    res.json({ 
      success: true,
      message: 'Login successful',
      user: { id: user.id, email: user.email, name: user.name }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ error: 'Logout failed' });
    }
    res.json({ success: true, message: 'Logged out successfully' });
  });
});

app.get('/api/auth/me', (req, res) => {
  if (!req.session.userId) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  
  const user = db.getUserById(req.session.userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }
  
  res.json({
    success: true,
    user: { 
      id: user.id, 
      email: user.email, 
      name: user.name,
      created_at: user.created_at,
      last_login: user.last_login
    }
  });
});

// Check authentication status
app.get('/api/auth/check', (req, res) => {
  if (!req.session.userId) {
    return res.status(401).json({ authenticated: false });
  }
  
  res.json({ authenticated: true, userId: req.session.userId });
});

// Get webhook URL for current user
app.get('/api/auth/webhook-url', requireAuth, (req, res) => {
  const user = db.getUserById(req.session.userId);
  if (!user || !user.api_key) {
    return res.status(404).json({ error: 'API key not found' });
  }
  
  // Get the domain from environment or request
  const domain = process.env.REPLIT_DEV_DOMAIN 
    ? `https://${process.env.REPLIT_DEV_DOMAIN}` 
    : `${req.protocol}://${req.get('host')}`;
  
  const webhookUrl = `${domain}/api/sms/webhook/${user.api_key}`;
  
  res.json({ 
    success: true, 
    webhookUrl: webhookUrl,
    apiKey: user.api_key
  });
});

// Middleware to check authentication
function requireAuth(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  next();
}

// Webhook endpoint for SMS forwarder apps (no auth required, uses API key in URL)
app.post('/api/sms/webhook/:apiKey', (req, res) => {
  try {
    const { apiKey } = req.params;
    
    // Find user by API key
    const user = db.getUserByApiKey(apiKey);
    if (!user) {
      console.log('Invalid API key:', apiKey);
      return res.status(401).json({ error: 'Invalid API key' });
    }
    
    console.log(`Webhook SMS received for user: ${user.email} (ID: ${user.id})`);
    console.log('Received SMS data:', JSON.stringify(req.body, null, 2));
    
    const { phone, message, text, body, from, sender, timestamp, time, deviceId, device_id, key, subject } = req.body;

    let smsPhone = phone || from || sender || 'Unknown';
    let smsMessage = message || text || body || key;

    // Handle SMS forwarder app format where actual message is after "Message:" keyword
    if (smsMessage && smsMessage.includes('Message:')) {
      const messageIndex = smsMessage.indexOf('Message:');
      if (messageIndex !== -1) {
        // Extract everything after the first "Message:" keyword and clean HTML tags
        smsMessage = smsMessage.substring(messageIndex + 8).trim().replace(/<br\s*\/?>/gi, ' ');
        console.log('Extracted SMS message from forwarder format:', smsMessage);
      }
    }

    if (!smsMessage) {
      console.log('Missing message field');
      return res.status(400).json({ 
        error: 'Message is required',
        received: req.body
      });
    }

    const smsData = {
      phone: smsPhone,
      message: smsMessage,
      timestamp: timestamp || time || new Date().toISOString(),
      deviceId: deviceId || device_id || 'unknown'
    };

    // Save SMS with user ID from API key
    const smsId = db.saveSMS(smsData, user.id);
    console.log('Webhook SMS saved successfully with ID:', smsId, 'for user:', user.id);

    const parsedTransaction = parseAndValidateTransaction(smsData);
    let transactionId = null;

    if (parsedTransaction && parsedTransaction.type === 'received') {
      // Clone transaction data and add sms_id, user_id, and manual_entry
      const transactionData = {
        ...parsedTransaction,
        sms_id: smsId,
        user_id: user.id,
        manual_entry: 0  // Webhook transactions are not manual entries
      };
      
      transactionId = db.saveTransaction(transactionData);
      console.log('Webhook transaction saved with ID:', transactionId);
      
      if (transactionData.status !== 'verified') {
        console.log('Adding to queue for reprocessing...');
        queueTransaction(transactionId);
      }
    }

    res.json({ 
      success: true, 
      message: 'SMS received successfully',
      smsId: smsId,
      transactionId: transactionId,
      userId: user.id
    });
  } catch (error) {
    console.error('Webhook error:', error);
    res.status(500).json({ error: 'Failed to process SMS' });
  }
});

app.post('/api/sms', requireAuth, (req, res) => {
  try {
    console.log('Received SMS data:', JSON.stringify(req.body, null, 2));
    console.log('Content-Type:', req.get('Content-Type'));
    
    const { phone, message, text, body, from, sender, timestamp, time, deviceId, device_id, key } = req.body;

    const smsPhone = phone || from || sender || 'Unknown';
    const smsMessage = message || text || body || key;

    if (!smsMessage) {
      console.log('Missing message field');
      return res.status(400).json({ 
        error: 'Message is required',
        received: req.body
      });
    }

    const smsData = {
      phone: smsPhone,
      message: smsMessage,
      timestamp: timestamp || time || new Date().toISOString(),
      deviceId: deviceId || device_id || 'unknown'
    };

    const smsId = db.saveSMS(smsData, req.session.userId);
    console.log('SMS saved successfully with ID:', smsId);

    const parsedTransaction = parseAndValidateTransaction(smsData);
    let transactionId = null;
    
    if (parsedTransaction) {
      const transactionData = {
        sms_id: smsId,
        type: parsedTransaction.type,
        amount: parsedTransaction.amount,
        phone: parsedTransaction.phone,
        balance: parsedTransaction.balance,
        trxID: parsedTransaction.trxID,
        date: parsedTransaction.date,
        fee: parsedTransaction.fee || 0,
        source: parsedTransaction.source,
        status: parsedTransaction.status || 'verified',
        confidence_score: parsedTransaction.confidence_score !== undefined ? parsedTransaction.confidence_score : 100,
        validation_notes: parsedTransaction.validation_notes || null,
        expected_balance: parsedTransaction.expected_balance || null,
        queue_status: parsedTransaction.queue_status || null,
        queued_at: parsedTransaction.queued_at || null,
        record_number: parsedTransaction.record_number || null,
        user_id: req.session.userId
      };
      
      transactionId = db.saveTransaction(transactionData);
      console.log(`Transaction parsed and saved with ID: ${transactionId}, Status: ${transactionData.status}, Confidence: ${transactionData.confidence_score.toFixed(1)}%`);
      
      if (transactionData.queue_status === 'pending_validation') {
        console.log(`🔄 Transaction ${transactionId} queued - triggering queue processor`);
        setTimeout(() => {
          processQueuedTransactions();
        }, 100);
      }
    }

    res.status(201).json({
      success: true,
      smsId,
      transactionId,
      parsed: !!parsedTransaction,
      message: 'SMS saved successfully' + (parsedTransaction ? ' and transaction parsed' : '')
    });
  } catch (error) {
    console.error('Error saving SMS:', error);
    res.status(500).json({ error: 'Failed to save SMS' });
  }
});

app.get('/api/sms', requireAuth, (req, res) => {
  try {
    let limit = parseInt(req.query.limit);
    let offset = parseInt(req.query.offset);

    if (isNaN(limit) || limit < 1) limit = 100;
    if (isNaN(offset) || offset < 0) offset = 0;

    if (limit > 1000) limit = 1000;

    const messages = db.getAllSMS(limit, offset, req.session.userId);
    const total = db.getSMSCount(req.session.userId);

    res.json({
      success: true,
      total,
      limit,
      offset,
      messages
    });
  } catch (error) {
    console.error('Error fetching SMS:', error);
    res.status(500).json({ error: 'Failed to fetch SMS' });
  }
});

app.get('/api/sms/:id', requireAuth, (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const sms = db.getSMSById(id, req.session.userId);

    if (!sms) {
      return res.status(404).json({ error: 'SMS not found' });
    }

    res.json({
      success: true,
      message: sms
    });
  } catch (error) {
    console.error('Error fetching SMS:', error);
    res.status(500).json({ error: 'Failed to fetch SMS' });
  }
});

app.get('/api/transactions', requireAuth, (req, res) => {
  try {
    let limit = parseInt(req.query.limit);
    let offset = parseInt(req.query.offset);

    if (isNaN(limit) || limit < 1) limit = 100;
    if (isNaN(offset) || offset < 0) offset = 0;
    if (limit > 1000) limit = 1000;

    const transactions = db.getAllTransactions(limit, offset, req.session.userId);
    const total = db.getTransactionCount(req.session.userId);

    res.json({
      success: true,
      total,
      limit,
      offset,
      transactions
    });
  } catch (error) {
    console.error('Error fetching transactions:', error);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

app.get('/api/transactions/:id', requireAuth, (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const transaction = db.getTransactionById(id, req.session.userId);

    if (!transaction) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    res.json({
      success: true,
      transaction
    });
  } catch (error) {
    console.error('Error fetching transaction:', error);
    res.status(500).json({ error: 'Failed to fetch transaction' });
  }
});

app.patch('/api/transactions/:id/review', requireAuth, (req, res) => {
  try {
    const validApiKey = process.env.REVIEW_API_KEY;
    
    if (!validApiKey) {
      console.error('Manual review endpoint called but REVIEW_API_KEY not configured');
      return res.status(503).json({ 
        error: 'Manual review endpoint disabled. Configure REVIEW_API_KEY environment variable to enable.' 
      });
    }
    
    const apiKey = req.headers['x-api-key'] || req.query.api_key;
    
    if (!apiKey || apiKey !== validApiKey) {
      console.warn(`Unauthorized review attempt for transaction ${req.params.id}`);
      return res.status(401).json({ 
        error: 'Unauthorized. Valid API key required for manual review.' 
      });
    }

    const id = parseInt(req.params.id);
    const { status, notes } = req.body;

    if (!status || !['verified', 'flagged', 'rejected'].includes(status)) {
      return res.status(400).json({ 
        error: 'Invalid status. Must be: verified, flagged, or rejected' 
      });
    }

    const transaction = db.getTransactionById(id, req.session.userId);
    if (!transaction) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    db.updateTransactionStatus(id, status, notes);
    
    console.log(`Transaction ${id} status manually updated to ${status} by authorized user`);

    res.json({
      success: true,
      message: `Transaction ${id} status updated to ${status}`
    });
  } catch (error) {
    console.error('Error updating transaction:', error);
    res.status(500).json({ error: 'Failed to update transaction' });
  }
});

app.post('/api/daily-balance', requireAuth, (req, res) => {
  try {
    const { date, starting_balance, notes } = req.body;

    if (!date || starting_balance === undefined || starting_balance === null) {
      return res.status(400).json({ 
        error: 'Date and starting_balance are required' 
      });
    }

    const balance = parseFloat(starting_balance);
    if (isNaN(balance) || balance < 0) {
      return res.status(400).json({ 
        error: 'Invalid starting_balance. Must be a positive number or zero.' 
      });
    }

    db.setDailyBalance(date, balance, notes || null, req.session.userId);
    console.log(`Daily balance set for ${date}: ৳${balance}`);

    res.status(201).json({
      success: true,
      message: `Daily balance set for ${date}`,
      data: { date, starting_balance: balance, notes }
    });
  } catch (error) {
    console.error('Error setting daily balance:', error);
    res.status(500).json({ error: 'Failed to set daily balance' });
  }
});

app.get('/api/daily-balance/:date', requireAuth, (req, res) => {
  try {
    const date = req.params.date;
    const dailyBalance = db.getDailyBalance(date, req.session.userId);

    if (!dailyBalance) {
      return res.status(404).json({ 
        error: 'No starting balance found for this date',
        date 
      });
    }

    res.json({
      success: true,
      data: dailyBalance
    });
  } catch (error) {
    console.error('Error fetching daily balance:', error);
    res.status(500).json({ error: 'Failed to fetch daily balance' });
  }
});

app.get('/api/daily-balances', requireAuth, (req, res) => {
  try {
    const balances = db.getAllDailyBalances(req.session.userId);

    res.json({
      success: true,
      total: balances.length,
      data: balances
    });
  } catch (error) {
    console.error('Error fetching daily balances:', error);
    res.status(500).json({ error: 'Failed to fetch daily balances' });
  }
});

app.get('/api/transactions/date/:date', requireAuth, (req, res) => {
  try {
    const date = req.params.date;
    const transactions = db.getTransactionsByDate(date, req.session.userId);

    res.json({
      success: true,
      date,
      total: transactions.length,
      transactions
    });
  } catch (error) {
    console.error('Error fetching transactions by date:', error);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

// Record-based endpoints
app.post('/api/record', requireAuth, (req, res) => {
  try {
    const { date, starting_balance, notes } = req.body;

    if (!date || starting_balance === undefined || starting_balance === null) {
      return res.status(400).json({ 
        error: 'Date and starting_balance are required' 
      });
    }

    const balance = parseFloat(starting_balance);
    if (isNaN(balance) || balance < 0) {
      return res.status(400).json({ 
        error: 'Invalid starting_balance. Must be a positive number or zero.' 
      });
    }

    const recordNumber = db.createRecord(date, balance, notes || null, req.session.userId);
    console.log(`Record ${recordNumber} created for ${date}: ৳${balance}`);

    res.status(201).json({
      success: true,
      message: `Record ${recordNumber} created successfully`,
      data: { 
        record_number: recordNumber,
        date, 
        starting_balance: balance, 
        notes 
      }
    });
  } catch (error) {
    console.error('Error creating record:', error);
    res.status(500).json({ error: 'Failed to create record' });
  }
});

app.get('/api/records', requireAuth, (req, res) => {
  try {
    const records = db.getAllRecords(req.session.userId);

    res.json({
      success: true,
      total: records.length,
      records
    });
  } catch (error) {
    console.error('Error fetching records:', error);
    res.status(500).json({ error: 'Failed to fetch records' });
  }
});

app.get('/api/records/:recordNumber', requireAuth, (req, res) => {
  try {
    const recordNumber = parseInt(req.params.recordNumber);
    
    if (isNaN(recordNumber)) {
      return res.status(400).json({ error: 'Invalid record number' });
    }

    const record = db.getRecordByNumber(recordNumber, req.session.userId);

    if (!record) {
      return res.status(404).json({ 
        error: 'Record not found',
        recordNumber 
      });
    }

    res.json({
      success: true,
      record
    });
  } catch (error) {
    console.error('Error fetching record:', error);
    res.status(500).json({ error: 'Failed to fetch record' });
  }
});

app.post('/api/transaction/manual', requireAuth, (req, res) => {
  try {
    const { record_number, amount, phone, balance, trxID, date } = req.body;

    if (!record_number || !amount || !phone || !balance || !trxID || !date) {
      return res.status(400).json({ 
        error: 'record_number, amount, phone, balance, trxID, and date are required' 
      });
    }

    const recordNumber = parseInt(record_number);
    if (isNaN(recordNumber)) {
      return res.status(400).json({ error: 'Invalid record_number' });
    }

    const record = db.getRecordByNumber(recordNumber, req.session.userId);
    if (!record) {
      return res.status(404).json({ error: 'Record not found or access denied' });
    }

    const parsedAmount = parseFloat(amount);
    const parsedBalance = parseFloat(balance);
    if (isNaN(parsedAmount) || isNaN(parsedBalance)) {
      return res.status(400).json({ error: 'Invalid amount or balance' });
    }

    const transactionData = {
      sms_id: null,
      type: 'received',
      amount: parsedAmount,
      phone: phone,
      balance: parsedBalance,
      trxID: trxID,
      date: date,
      fee: 0,
      source: 'bKash',
      status: 'verified',
      confidence_score: 100,
      validation_notes: '🖊️ Manually entered transaction',
      expected_balance: null,
      queue_status: null,
      queued_at: null,
      record_number: recordNumber,
      manual_entry: 1,
      user_id: req.session.userId
    };

    const transactionId = db.saveTransaction(transactionData);
    console.log(`🖊️ Manual transaction ${transactionId} created for Record ${recordNumber}: ৳${parsedAmount}`);

    res.status(201).json({
      success: true,
      message: 'Manual transaction created successfully',
      transactionId,
      data: transactionData
    });
  } catch (error) {
    console.error('Error creating manual transaction:', error);
    res.status(500).json({ error: 'Failed to create manual transaction' });
  }
});

app.get('/api/transactions/record/:recordNumber', requireAuth, (req, res) => {
  try {
    const recordNumber = parseInt(req.params.recordNumber);
    
    if (isNaN(recordNumber)) {
      return res.status(400).json({ error: 'Invalid record number' });
    }

    const transactions = db.getTransactionsByRecord(recordNumber);

    res.json({
      success: true,
      recordNumber,
      total: transactions.length,
      transactions
    });
  } catch (error) {
    console.error('Error fetching transactions by record:', error);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`SMS Forwarder Service running on http://0.0.0.0:${PORT}`);
  startQueueProcessor();
});
