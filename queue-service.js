const db = require('./database');
const { validateTransaction, checkSubsequentVerification } = require('./validator');

const QUEUE_TIMEOUT_SECONDS = 30;

function processQueuedTransactions() {
  const queuedTransactions = db.getQueuedTransactions();
  
  if (queuedTransactions.length === 0) {
    return { processed: 0, verified: 0, stillPending: 0 };
  }

  const sortedTransactions = queuedTransactions.sort((a, b) => {
    const dateA = new Date(a.date);
    const dateB = new Date(b.date);
    return dateA - dateB;
  });

  let verified = 0;
  let stillPending = 0;

  for (const transaction of sortedTransactions) {
    // First, check if subsequent transactions confirm this pending one
    const subsequentConfirmation = checkSubsequentVerification(transaction, transaction.record_number);
    
    if (subsequentConfirmation && subsequentConfirmation.confirmedBySubsequent) {
      // Confirmed by subsequent verified transactions!
      const confirmNote = `✨ Confirmed by ${subsequentConfirmation.subsequentCount} subsequent transactions (${subsequentConfirmation.subsequentTrxIDs})`;
      const missingNote = subsequentConfirmation.missingAmount > 0 
        ? ` - detected ৳${subsequentConfirmation.missingAmount.toFixed(2)} missing amount before this transaction`
        : '';
      const expectedNote = subsequentConfirmation.originalExpectedBalance 
        ? ` (expected ৳${subsequentConfirmation.originalExpectedBalance.toFixed(2)}, actual ৳${transaction.balance.toFixed(2)})`
        : '';
      
      const updates = {
        status: 'verified',
        confidence_score: 100,
        validation_notes: confirmNote + missingNote + expectedNote,
        expected_balance: subsequentConfirmation.originalExpectedBalance || transaction.balance,
        queue_status: 'completed'
      };
      
      db.updateTransaction(transaction.id, updates);
      verified++;
      console.log(`✨ Transaction ${transaction.id} confirmed by subsequent transactions (Record ${transaction.record_number}, TrxID: ${transaction.trxID})`);
      continue;
    }
    
    // If not confirmed by subsequent, try normal validation
    const validation = validateTransaction(transaction, transaction.record_number);
    
    if (validation.status === 'verified') {
      const updates = {
        status: 'verified',
        confidence_score: validation.confidence_score,
        validation_notes: validation.validation_notes,
        expected_balance: validation.expected_balance,
        queue_status: 'completed'
      };
      
      db.updateTransaction(transaction.id, updates);
      verified++;
      console.log(`✅ Transaction ${transaction.id} verified from queue (Record ${transaction.record_number}, TrxID: ${transaction.trxID})`);
    } else {
      stillPending++;
      const updates = {
        confidence_score: validation.confidence_score,
        validation_notes: validation.validation_notes,
        expected_balance: validation.expected_balance
      };
      db.updateTransaction(transaction.id, updates);
      console.log(`⏳ Transaction ${transaction.id} still pending in Record ${transaction.record_number} (TrxID: ${transaction.trxID})`);
    }
  }

  return { 
    processed: sortedTransactions.length, 
    verified, 
    stillPending
  };
}

function processExpiredQueuedTransactions() {
  const expiredTransactions = db.getExpiredQueuedTransactions(QUEUE_TIMEOUT_SECONDS);
  
  if (expiredTransactions.length === 0) {
    return { expired: 0 };
  }

  for (const transaction of expiredTransactions) {
    const updates = {
      status: 'rejected',
      confidence_score: 0,
      validation_notes: `Timeout: No matching transactions received within ${QUEUE_TIMEOUT_SECONDS} seconds`,
      queue_status: 'expired'
    };
    
    db.updateTransaction(transaction.id, updates);
    console.log(`⏱️ Transaction ${transaction.id} expired and rejected (TrxID: ${transaction.trxID})`);
  }

  return { expired: expiredTransactions.length };
}

function shouldQueueTransaction(validationResult) {
  if (!validationResult.checks || !validationResult.checks.balance) {
    return false;
  }
  
  const balanceCheck = validationResult.checks.balance;
  
  if (balanceCheck.valid === false && balanceCheck.reason && 
      balanceCheck.reason.includes('Balance mismatch')) {
    return true;
  }
  
  return false;
}

function queueTransaction(transactionId) {
  const updates = {
    queue_status: 'pending_validation',
    queued_at: new Date().toISOString(),
    status: 'pending',
    validation_notes: 'Queued for reordering - waiting for missing transactions'
  };
  
  db.updateTransaction(transactionId, updates);
  console.log(`🔄 Transaction ${transactionId} queued for processing (balance mismatch detected)`);
}

async function startQueueProcessor() {
  setInterval(() => {
    try {
      const expiredResult = processExpiredQueuedTransactions();
      if (expiredResult.expired > 0) {
        console.log(`🧹 Processed ${expiredResult.expired} expired transactions`);
      }
      
      const queueResult = processQueuedTransactions();
      if (queueResult.processed > 0) {
        console.log(`📊 Queue processed: ${queueResult.verified} verified, ${queueResult.rejected} rejected`);
      }
    } catch (error) {
      console.error('Queue processor error:', error);
    }
  }, 5000);
  
  console.log('✅ Queue processor started (checking every 5 seconds)');
}

module.exports = {
  processQueuedTransactions,
  processExpiredQueuedTransactions,
  shouldQueueTransaction,
  queueTransaction,
  startQueueProcessor,
  QUEUE_TIMEOUT_SECONDS
};
