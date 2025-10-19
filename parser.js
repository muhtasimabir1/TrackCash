function normalizeAmount(amountString) {
  if (!amountString || typeof amountString !== 'string') {
    return 0;
  }
  const normalized = parseFloat(amountString.replace(/,/g, '').trim());
  return isNaN(normalized) ? 0 : normalized;
}

function normalizeDate(dateString) {
  if (!dateString) {
    console.warn('Empty date string, using current time');
    return new Date().toISOString();
  }
  
  const monthMap = {
    'jan': 0, 'january': 0,
    'feb': 1, 'february': 1,
    'mar': 2, 'march': 2,
    'apr': 3, 'april': 3,
    'may': 4,
    'jun': 5, 'june': 5,
    'jul': 6, 'july': 6,
    'aug': 7, 'august': 7,
    'sep': 8, 'september': 8,
    'oct': 9, 'october': 9,
    'nov': 10, 'november': 10,
    'dec': 11, 'december': 11
  };
  
  // Helper to convert BDT to UTC (BDT = UTC+6)
  function bdtToUTC(year, month, day, hours, minutes) {
    // Create date string in BDT timezone
    const bdtDateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00+06:00`;
    return new Date(bdtDateStr);
  }
  
  const patterns = [
    {
      regex: /(\d{1,2})\s+([a-z]+)\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)/i,
      handler: (match) => {
        const [, day, monthStr, year, hoursStr, minutes, ampm] = match;
        const month = monthMap[monthStr.toLowerCase()];
        if (month === undefined) return null;
        
        let hours = parseInt(hoursStr);
        if (ampm.toLowerCase() === 'pm' && hours !== 12) {
          hours += 12;
        } else if (ampm.toLowerCase() === 'am' && hours === 12) {
          hours = 0;
        }
        
        return bdtToUTC(year, month, day, hours, parseInt(minutes));
      }
    },
    {
      regex: /(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)/i,
      handler: (match) => {
        const [, day, month, year, hoursStr, minutes, ampm] = match;
        let hours = parseInt(hoursStr);
        if (ampm.toLowerCase() === 'pm' && hours !== 12) {
          hours += 12;
        } else if (ampm.toLowerCase() === 'am' && hours === 12) {
          hours = 0;
        }
        return bdtToUTC(year, month - 1, day, hours, parseInt(minutes));
      }
    },
    {
      regex: /(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/,
      handler: (match) => {
        const [, day, month, year, hours, minutes] = match;
        return bdtToUTC(year, month - 1, day, parseInt(hours), parseInt(minutes));
      }
    }
  ];
  
  for (const { regex, handler } of patterns) {
    const match = dateString.match(regex);
    if (match) {
      const date = handler(match);
      if (date && !isNaN(date.getTime())) {
        return date.toISOString();
      }
    }
  }
  
  console.error('Failed to parse date:', dateString, '- using current time as fallback');
  return new Date().toISOString();
}

function parseBkashTransaction(messageText) {
  const pattern = /You have received Tk ([\d,\.]+) from (\d+)\. Fee Tk ([\d,\.]+)\. Balance Tk ([\d,\.]+)\. TrxID ([A-Z0-9_]+) at (.+)/i;
  
  const match = messageText.match(pattern);
  
  if (match) {
    const phone = match[2].replace(/\D/g, '');
    
    return {
      type: 'received',
      amount: normalizeAmount(match[1]),
      phone: phone || 'Unknown',
      fee: normalizeAmount(match[3]),
      balance: normalizeAmount(match[4]),
      trxID: match[5],
      date: normalizeDate(match[6]),
      originalDate: match[6],
      parsed: true
    };
  }

  return null;
}

function extractMessageFromForwardedSMS(rawMessage) {
  const htmlBrPattern = /Message:\s*(.+?)(?:\s*\(\d{2}\/\d{2}\/\d{4}\s+\d{1,2}:\d{2}\s*(?:am|pm)\))?$/i;
  const match = rawMessage.match(htmlBrPattern);
  
  if (match) {
    return match[1].trim();
  }
  
  return rawMessage;
}

function parseTransaction(smsData) {
  const message = extractMessageFromForwardedSMS(smsData.message);
  
  const transaction = parseBkashTransaction(message);
  
  if (transaction) {
    return {
      ...transaction,
      originalMessage: smsData.message,
      source: 'bKash'
    };
  }

  return null;
}

function parseAndValidateTransaction(smsData) {
  const { validateTransaction } = require('./validator');
  const { shouldQueueTransaction } = require('./queue-service');
  const { getLatestRecord, getTransactionByTrxID } = require('./database');
  
  const parsed = parseTransaction(smsData);
  
  if (!parsed) {
    return null;
  }
  
  // Get latest record number to assign to this transaction
  const latestRecord = getLatestRecord();
  const recordNumber = latestRecord ? latestRecord.record_number : null;
  
  if (!recordNumber) {
    console.warn('⚠️ No record found - transaction cannot be saved without a record');
    return null;
  }
  
  // Check for duplicate TrxID
  const existingTransaction = getTransactionByTrxID(parsed.trxID);
  if (existingTransaction) {
    console.warn(`🔁 Duplicate transaction detected - TrxID ${parsed.trxID} already exists (Transaction ID: ${existingTransaction.id})`);
    return {
      ...parsed,
      record_number: recordNumber,
      status: 'duplicate',
      confidence_score: 0,
      validation_notes: `Duplicate transaction - TrxID ${parsed.trxID} already exists`,
      expected_balance: null,
      queue_status: null,
      queued_at: null
    };
  }
  
  const validation = validateTransaction(parsed, recordNumber);
  
  const shouldQueue = shouldQueueTransaction(validation);
  
  if (shouldQueue) {
    return {
      ...parsed,
      record_number: recordNumber,
      status: 'pending',
      confidence_score: validation.confidence_score,
      validation_notes: 'Queued for reordering - balance mismatch detected',
      expected_balance: validation.expected_balance,
      queue_status: 'pending_validation',
      queued_at: new Date().toISOString(),
      validationChecks: validation.checks
    };
  }
  
  return {
    ...parsed,
    record_number: recordNumber,
    status: validation.status,
    confidence_score: validation.confidence_score,
    validation_notes: validation.validation_notes,
    expected_balance: validation.expected_balance,
    queue_status: null,
    queued_at: null
  };
}

module.exports = {
  parseTransaction,
  parseBkashTransaction,
  extractMessageFromForwardedSMS,
  parseAndValidateTransaction
};
