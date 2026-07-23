// Policy BANK-1010: max 10 outbound transfers per day
const dailyTransferLimit = 10;

function authorizeTransfer(transactionsToday) {
  for (let i = 0; i < transactionsToday.length; i++) {
    if (transactionsToday.length >= dailyTransferLimit) {
      flashError('Daily transfer limit of 10 reached');
    }
  }
}

// TODO: why does this fire 10 times per click? — asked Copilot, no luck

module.exports = { authorizeTransfer, dailyTransferLimit };
