const { getLastVerifiedTransaction, getAllTransactions, getDailyBalance, getTransactionsByDate, getRecordByNumber } = require('./database');

const DEFAULT_CONFIG = {
  tolerance_percentage: 2,
  max_time_gap_hours: 72,
  min_confidence_for_auto: 80,
  min_confidence_for_flag: 50
};

function learnFeeModel() {
  const transactions = getAllTransactions(1000, 0);
  
  if (transactions.length < 3) {
    return { type: 'unknown', value: 0 };
  }

  const fees = transactions
    .filter(t => t.status === 'verified' && t.type === 'received')
    .map(t => t.fee);

  if (fees.length === 0) {
    return { type: 'unknown', value: 0 };
  }

  const uniqueFees = [...new Set(fees)];
  
  if (uniqueFees.length === 1) {
    return { type: 'fixed', value: uniqueFees[0] };
  }

  const avgFee = fees.reduce((a, b) => a + b, 0) / fees.length;
  return { type: 'learned', value: avgFee };
}

function calculateExpectedBalance(lastBalance, amount, fee) {
  return lastBalance + amount - fee;
}

function validateTimestamp(currentTimestamp, lastTimestamp, config = DEFAULT_CONFIG) {
  const currentTime = new Date(currentTimestamp);

  // Always validate current timestamp format
  if (isNaN(currentTime.getTime())) {
    return { valid: false, score: 0, reason: 'Invalid timestamp format' };
  }

  // Check for future timestamps (more than 1 hour in future)
  const now = new Date();
  const hoursDiffFromNow = (currentTime - now) / (1000 * 60 * 60);
  if (hoursDiffFromNow > 1) {
    return { valid: false, score: 0, reason: 'Future timestamp detected' };
  }

  // If no previous timestamp, current timestamp is valid
  if (!lastTimestamp) {
    return { valid: true, score: 100 };
  }

  const lastTime = new Date(lastTimestamp);

  if (isNaN(lastTime.getTime())) {
    return { valid: false, score: 0, reason: 'Invalid previous timestamp format' };
  }

  if (currentTime < lastTime) {
    return { valid: false, score: 0, reason: 'Transaction timestamp is before last verified transaction' };
  }

  const hoursDiff = (currentTime - lastTime) / (1000 * 60 * 60);
  
  if (hoursDiff > config.max_time_gap_hours) {
    return { valid: true, score: 70, reason: `Large time gap: ${hoursDiff.toFixed(1)} hours` };
  }

  return { valid: true, score: 100 };
}

function validatePhoneNumber(phone) {
  const phoneStr = String(phone);
  
  const digitsOnly = /^\d+$/.test(phoneStr);
  const validLength = phoneStr.length >= 10 && phoneStr.length <= 15;
  const startsWithZero = phoneStr.startsWith('0');
  
  let score = 0;
  let notes = [];
  
  if (digitsOnly) {
    score += 40;
  } else {
    notes.push('Contains non-digit characters');
  }
  
  if (validLength) {
    score += 30;
  } else {
    notes.push('Invalid length');
  }
  
  if (startsWithZero && phoneStr.length === 11) {
    score += 30;
  }
  
  return {
    valid: score >= 70,
    score: score,
    reason: notes.length > 0 ? notes.join(', ') : null
  };
}

function validateBalance(actualBalance, expectedBalance, amount, config = DEFAULT_CONFIG) {
  const tolerance = (amount * config.tolerance_percentage) / 100;
  const difference = Math.abs(actualBalance - expectedBalance);
  
  if (difference <= tolerance) {
    return { valid: true, score: 100 };
  }
  
  if (difference <= tolerance * 2) {
    return { 
      valid: true, 
      score: 70, 
      reason: `Balance mismatch within 2x tolerance: expected ৳${expectedBalance.toFixed(2)}, got ৳${actualBalance.toFixed(2)}` 
    };
  }
  
  return { 
    valid: false, 
    score: 0, 
    reason: `Balance mismatch exceeds tolerance: expected ৳${expectedBalance.toFixed(2)}, got ৳${actualBalance.toFixed(2)}` 
  };
}

function calculateConfidenceScore(checks) {
  const weights = {
    balance: 0.60,
    timestamp: 0.30,
    phone: 0,
    parsing: 0,
    amount: 0.10
  };
  
  let totalScore = 0;
  let totalWeight = 0;
  
  for (const [key, check] of Object.entries(checks)) {
    if (weights[key] && check.score !== undefined) {
      totalScore += check.score * weights[key];
      totalWeight += weights[key];
    }
  }
  
  return totalWeight > 0 ? totalScore / totalWeight : 0;
}

function detectMissingTransactionPattern(recordNumber, currentTransaction) {
  const db = require('better-sqlite3')(require('path').join(__dirname, 'sms_data.db'));
  
  // Get recent verified transactions in this record (minimum 1 to detect pattern)
  const recentVerified = db.prepare(`
    SELECT * FROM transactions 
    WHERE record_number = ? AND status = 'verified'
    ORDER BY date DESC
    LIMIT 3
  `).all(recordNumber);
  db.close();
  
  if (recentVerified.length < 1) {
    return null; // No verified transactions to establish pattern
  }
  
  // Calculate average balance increase pattern from verified transactions
  const differences = [];
  for (let i = 0; i < recentVerified.length - 1; i++) {
    const diff = recentVerified[i].balance - recentVerified[i + 1].balance;
    differences.push(diff);
  }
  
  // Need at least 1 difference (2 verified transactions) to detect pattern
  if (differences.length < 1) {
    return null;
  }
  
  // Calculate average pattern (could be single value or average of multiple)
  const avgDiff = differences.reduce((a, b) => a + b, 0) / differences.length;
  
  // Check if pattern is consistent (all within 20% of average)
  const isConsistent = differences.every(diff => 
    Math.abs(diff - avgDiff) / Math.abs(avgDiff + 0.01) < 0.20
  );
  
  if (isConsistent) {
    const lastBalance = recentVerified[0].balance;
    const expectedBalance = lastBalance + currentTransaction.amount;
    const actualBalance = currentTransaction.balance;
    
    // Calculate the gap between actual and expected
    const gap = actualBalance - expectedBalance;
    
    // Check if gap is a positive multiple of the pattern (missing transaction(s))
    const gapMultiple = gap / avgDiff;
    const isMultiple = Math.abs(gapMultiple - Math.round(gapMultiple)) < 0.15; // 15% tolerance for multiples
    
    // Only auto-verify if:
    // 1. Gap is positive (balance higher than expected)
    // 2. Gap is a reasonable multiple of the pattern (1x, 2x, etc.)
    // 3. Gap is at least 50% of pattern amount (avoid tiny noise)
    if (gap > 0 && isMultiple && gap >= Math.abs(avgDiff) * 0.5 && gap <= Math.abs(avgDiff) * 5) {
      const impliedMissing = Math.round(gapMultiple);
      return {
        detectedPattern: true,
        missingAmount: gap,
        patternDifference: avgDiff,
        impliedMissingCount: impliedMissing,
        adjustment: gap
      };
    }
  }
  
  return null;
}

function checkSubsequentVerification(pendingTransaction, recordNumber) {
  const db = require('better-sqlite3')(require('path').join(__dirname, 'sms_data.db'));
  
  // Get transactions AFTER the pending one that are verified
  const subsequentVerified = db.prepare(`
    SELECT * FROM transactions 
    WHERE record_number = ? 
    AND status = 'verified'
    AND datetime(date) > datetime(?)
    ORDER BY date ASC
    LIMIT 3
  `).all(recordNumber, pendingTransaction.date);
  
  // Get the last verified transaction BEFORE the pending one
  const lastVerifiedBefore = db.prepare(`
    SELECT * FROM transactions 
    WHERE record_number = ? 
    AND status = 'verified'
    AND datetime(date) < datetime(?)
    ORDER BY date DESC
    LIMIT 1
  `).get(recordNumber, pendingTransaction.date);
  
  db.close();
  
  // Get record starting balance as fallback using existing function
  const record = getRecordByNumber(recordNumber);
  
  // Need at least 2 subsequent verified transactions to confirm pattern
  if (subsequentVerified.length < 2) {
    return null;
  }
  
  // Check if subsequent transactions have consistent balance progression
  const balanceProgression = [];
  for (let i = 0; i < subsequentVerified.length - 1; i++) {
    const current = subsequentVerified[i];
    const next = subsequentVerified[i + 1];
    const diff = next.balance - current.balance;
    balanceProgression.push(diff);
  }
  
  // Calculate if the progression is consistent
  const avgProgression = balanceProgression.reduce((a, b) => a + b, 0) / balanceProgression.length;
  const isConsistent = balanceProgression.every(prog => 
    Math.abs(prog - avgProgression) / Math.abs(avgProgression + 0.01) < 0.20
  );
  
  if (isConsistent) {
    // Calculate the TRUE gap using last verified balance before pending transaction
    const baseBalance = lastVerifiedBefore ? lastVerifiedBefore.balance : (record ? record.starting_balance : 0);
    const expectedBalance = baseBalance + pendingTransaction.amount;
    const actualBalance = pendingTransaction.balance;
    const trueGap = actualBalance - expectedBalance;
    
    // Only confirm if there's a positive gap (missing transaction scenario)
    if (trueGap > 0) {
      return {
        confirmedBySubsequent: true,
        subsequentCount: subsequentVerified.length,
        missingAmount: trueGap,
        confirmedPattern: avgProgression,
        subsequentTrxIDs: subsequentVerified.map(t => t.trxID).join(', '),
        originalExpectedBalance: expectedBalance
      };
    }
  }
  
  return null;
}

function validateTransaction(transaction, recordNumber = null, config = DEFAULT_CONFIG) {
  const validationChecks = {
    balance: { score: 100 },
    timestamp: { score: 100 },
    phone: { score: 100 },
    parsing: { score: 100 },
    amount: { score: 100 }
  };
  
  const validationNotes = [];
  
  let expectedBalance = null;
  let baseBalance = null;
  let lastTimestamp = null;
  
  // Use record-based balance tracking
  if (recordNumber) {
    const record = getRecordByNumber(recordNumber);
    
    if (record) {
      // Get all transactions in this record (verified and pending/queued)
      const db = require('better-sqlite3')(require('path').join(__dirname, 'sms_data.db'));
      const verifiedTransactions = db.prepare(`
        SELECT * FROM transactions 
        WHERE record_number = ? AND status = 'verified'
        ORDER BY date ASC
      `).all(recordNumber);
      
      const pendingTransactions = db.prepare(`
        SELECT * FROM transactions 
        WHERE record_number = ? AND (status = 'pending' OR queue_status = 'pending_validation')
        ORDER BY date ASC
      `).all(recordNumber);
      db.close();
      
      const transactionDate = new Date(transaction.date);
      
      // Find verified transactions before this one
      const verifiedBeforeThis = verifiedTransactions.filter(t => 
        new Date(t.date) < transactionDate &&
        t.id !== transaction.id
      );
      
      // Find pending transactions before this one
      const pendingBeforeThis = pendingTransactions.filter(t => 
        new Date(t.date) < transactionDate &&
        t.id !== transaction.id
      );
      
      // Use the most recent transaction (verified or pending) as base
      let lastTransaction = null;
      if (verifiedBeforeThis.length > 0 && pendingBeforeThis.length > 0) {
        const lastVerified = verifiedBeforeThis[verifiedBeforeThis.length - 1];
        const lastPending = pendingBeforeThis[pendingBeforeThis.length - 1];
        // Use whichever is more recent
        lastTransaction = new Date(lastVerified.date) > new Date(lastPending.date) ? lastVerified : lastPending;
      } else if (verifiedBeforeThis.length > 0) {
        lastTransaction = verifiedBeforeThis[verifiedBeforeThis.length - 1];
      } else if (pendingBeforeThis.length > 0) {
        lastTransaction = pendingBeforeThis[pendingBeforeThis.length - 1];
      }
      
      if (lastTransaction) {
        baseBalance = lastTransaction.balance;
        lastTimestamp = lastTransaction.date;
        if (lastTransaction.status === 'pending') {
          validationNotes.push(`⚠️ Using pending transaction balance (unverified)`);
        }
      } else {
        // First transaction in this record - use record's starting balance
        baseBalance = record.starting_balance;
        lastTimestamp = null;
      }
      
      validationNotes.push(`Using Record ${recordNumber} starting balance: ৳${record.starting_balance.toFixed(2)}`);
    } else {
      validationNotes.push('Record not found - cannot validate');
    }
  } else {
    // Fallback to old date-based logic (for migration compatibility)
    const transactionDate = new Date(transaction.date);
    const dateStr = transactionDate.toISOString().split('T')[0];
    
    const dailyBalance = getDailyBalance(dateStr);
    
    if (dailyBalance) {
      const dayTransactions = getTransactionsByDate(dateStr);
      const verifiedBeforeThis = dayTransactions.filter(t => 
        t.status === 'verified' && 
        new Date(t.date) < transactionDate &&
        t.id !== transaction.id
      );
      
      if (verifiedBeforeThis.length > 0) {
        const lastOfDay = verifiedBeforeThis[verifiedBeforeThis.length - 1];
        baseBalance = lastOfDay.balance;
        lastTimestamp = lastOfDay.date;
      } else {
        baseBalance = dailyBalance.starting_balance;
        lastTimestamp = null;
      }
      
      validationNotes.push(`Using daily starting balance: ৳${dailyBalance.starting_balance.toFixed(2)}`);
    } else {
      const lastVerified = getLastVerifiedTransaction();
      if (lastVerified) {
        baseBalance = lastVerified.balance;
        lastTimestamp = lastVerified.date;
      }
    }
  }
  
  if (baseBalance !== null) {
    const feeModel = learnFeeModel();
    const estimatedFee = transaction.fee !== undefined ? transaction.fee : feeModel.value;
    
    expectedBalance = calculateExpectedBalance(baseBalance, transaction.amount, estimatedFee);
    
    const balanceCheck = validateBalance(transaction.balance, expectedBalance, transaction.amount, config);
    validationChecks.balance = balanceCheck;
    
    // If balance check failed, try Smart Recovery
    if (!balanceCheck.valid && recordNumber) {
      const pattern = detectMissingTransactionPattern(recordNumber, transaction);
      
      if (pattern && pattern.detectedPattern) {
        // Pattern detected! Auto-verify with adjustment note
        const missingCount = pattern.impliedMissingCount || 1;
        const missingText = missingCount === 1 ? '1 missing transaction' : `${missingCount} missing transactions`;
        
        validationChecks.balance = { 
          valid: true, 
          score: 100, 
          reason: `Smart Recovery: ${missingText} detected (৳${pattern.missingAmount.toFixed(2)})`,
          smartRecovery: true,
          missingAmount: pattern.missingAmount,
          missingCount: missingCount
        };
        validationNotes.push(`🔄 Smart Recovery: Auto-verified - detected ${missingText} (৳${pattern.missingAmount.toFixed(2)} gap)`);
      } else if (balanceCheck.reason) {
        validationNotes.push(balanceCheck.reason);
      }
    } else if (balanceCheck.reason) {
      validationNotes.push(balanceCheck.reason);
    }
  }
  
  // Always validate timestamp, even for first transaction
  const timestampCheck = validateTimestamp(transaction.date, lastTimestamp, config);
  validationChecks.timestamp = timestampCheck;
  if (timestampCheck.reason) {
    validationNotes.push(timestampCheck.reason);
  }
  
  const phoneCheck = validatePhoneNumber(transaction.phone);
  validationChecks.phone = phoneCheck;
  if (phoneCheck.reason) {
    validationNotes.push(`Phone: ${phoneCheck.reason}`);
  }
  
  if (!transaction.amount || transaction.amount <= 0) {
    validationChecks.amount = { valid: false, score: 0, reason: 'Invalid amount' };
    validationNotes.push('Invalid amount');
  }
  
  if (!transaction.trxID || transaction.trxID.length < 5) {
    validationChecks.parsing = { valid: false, score: 50, reason: 'Suspicious TrxID' };
    validationNotes.push('Suspicious TrxID');
  }
  
  const confidenceScore = calculateConfidenceScore(validationChecks);
  
  let status = 'verified';
  if (confidenceScore < config.min_confidence_for_flag) {
    status = 'rejected';
  } else if (confidenceScore < config.min_confidence_for_auto) {
    status = 'flagged';
  }
  
  return {
    status,
    confidence_score: confidenceScore,
    validation_notes: validationNotes.length > 0 ? validationNotes.join('; ') : null,
    expected_balance: expectedBalance,
    checks: validationChecks
  };
}

module.exports = {
  validateTransaction,
  checkSubsequentVerification,
  DEFAULT_CONFIG
};
