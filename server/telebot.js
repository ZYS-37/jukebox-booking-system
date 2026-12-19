const { telegramCall } = require('./telegramApi')

// Legacy notification templates remain available for the booking migration.
// The webhook handles private-chat linking without email.
const bot = {
  sendMessage: (chatId, message, options = {}) => telegramCall('sendMessage', {
    chat_id: chatId, text: message, ...options
  })
}

function sendMessage(chatId, message) {
  return bot.sendMessage(chatId, message, { parse_mode: 'HTML' })
}

function formatDate(slotDate) {
  if (slotDate instanceof Date) return slotDate.toISOString().split('T')[0]
  return String(slotDate).slice(0, 10)
}

function formatTime(slotTime) {
  return String(slotTime).slice(0, 5)
}

function BiddingOpen(chatId, bandName) {
  sendMessage(chatId,
    `🎵 <b>Bidding is now open!</b>\n\nHi ${bandName}, submit your band's ranked slot preferences before <b>Thursday 12:00 PM</b>.`)
}

function BiddingDeadlineReminder(chatId, bandName) {
  sendMessage(chatId,
    `⚠️ <b>WARNING!</b>\n\nHi ${bandName}, you have <b>24 hours left</b> to submit your bids!\n\nDeadline: <b>Thursday 12:00 PM</b>`)
}

function SlotConfirmed(chatId, bandName, slotDate, slotTime) {
  sendMessage(chatId,
    `✅ <b>Slot Confirmed!</b>\n\nHi ${bandName}, your booking for <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b> has been confirmed! 🎸`)
}

function ConfirmationReminder(chatId, bandName, slotDate, slotTime) {
  sendMessage(chatId,
    `⏰ <b>Confirmation Reminder!</b>\n\nHi ${bandName}, please confirm your slot for <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b>.\n\n⚠️ If not confirmed, the slot will be <b>automatically released</b>!`)
}

function PoolSlotAvailable(chatId, username, slotDate, slotTime) {
  sendMessage(chatId,
    `🎵 <b>A Slot Just Opened Up!</b>\n\nHi ${username}, <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b> is now available for self-practice. Open the app to grab it before someone else does! 👉`)
}

function SlotReleased(chatId, bandName, slotDate, slotTime) {
  sendMessage(chatId,
    `❌ <b>Slot Released</b>\n\nHi ${bandName}, unfortunately, your slot on <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b> has been released back to the pool as it was not confirmed in time.`)
}

function BandSlotConfirmedMember(chatId, username, bandName, slotDate, slotTime) {
  sendMessage(chatId,
    `✅ <b>Your Band Got a Slot!</b>\n\nHi ${username}, <b>${bandName}</b> has been allocated <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b>. See you at practice! 🎸`)
}

function BookingOpen(chatId, username) {
  sendMessage(chatId,
    `🎵 <b>Self Practice Booking is Open!</b>\n\nHi ${username}, booking for next week's slots is now open!\n\n👉 Open the app to book your slot`)
}

function SlotDisplaced(chatId, username, slotDate, slotTime) {
  sendMessage(chatId,
    `⚠️ <b>Extra Slot Taken</b>\n\nHi ${username}, your extra slot on <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b> has been claimed by another user who had no primary slot.\n\nPlease rebook a new slot!`)
}

function SlotReminder(chatId, username, slotDate, slotTime) {
  sendMessage(chatId,
    `⏰ <b>Reminder!</b>\n\nHi ${username}, your session starts in <b>15 minutes</b>!\n📅 ${formatDate(slotDate)} ${formatTime(slotTime)}`)
}

function DayBeforeReminder(chatId, name, slotDate, slotTime) {
  sendMessage(chatId,
    `📅 <b>Practice Tomorrow!</b>\n\nHi ${name}, just a reminder that you have a session tomorrow at <b>${formatTime(slotTime)}</b> (${formatDate(slotDate)}). See you there! 🎶`)
}

function BookingCancelled(chatId, username, slotDate, slotTime) {
  sendMessage(chatId,
    `🗑️ <b>Booking Cancelled</b>\n\nHi ${username}, your booking on <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b> has been cancelled and the slot returned to the pool.`)
}

function IndividualBookingConfirmed(chatId, username, slotDate, slotTime, slotCategory) {
  sendMessage(chatId,
    `✅ <b>Slot Booked!</b>\n\nHi ${username}, your <b>${slotCategory}</b> self-practice slot on <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b> is confirmed. 🎵`)
}

function Dehumidifier(chatId, username) {
  sendMessage(chatId,
    `🚨 <b>Action Required!</b>\n\nHi ${username}, you are the last user today. Please empty the dehumidifier and submit a photo. ⏱ 30 minutes remaining.`)
}

function DehumidifierBump(chatId, username) {
  sendMessage(chatId,
    `🚨 <b>Dehumidifier Photo Missing!</b>\n\nHi ${username}, you have not submitted your dehumidifier photo yet.\n\nPlease do so immediately!`)
}

function AccountApproved(chatId, username) {
  sendMessage(chatId,
    `✅ <b>Account Approved!</b>\n\nHi ${username}, your JukeBox account has been approved!\n\nYou can now log in and start booking slots. 🎸`)
}

function AdminSlotReleased(chatId, slotDate, slotTime, bandName) {
  sendMessage(chatId,
    `🔔 <b>Slot Released</b>\n\nThe slot on <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b> held by <b>${bandName}</b> has been released back to the pool.`)
}

function AdminDehumidifierMissing(chatId, username, slotDate) {
  sendMessage(chatId,
    `⚠️ <b>Missing Dehumidifier Photo!</b>\n\nThe last user <b>${username}</b> on <b>${formatDate(slotDate)}</b> has not submitted a dehumidifier photo after 30 minutes.\n\nPlease follow up!`)
}

function HumidifierFlagged(chatId, name, slotDate, slotTime) {
  sendMessage(chatId,
    `⚠️ <b>Humidifier Photo Flagged!</b>\n\nHi ${name}, admin has flagged your humidifier photo for <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b> as incorrect.\n\nPlease log in and replace it with a clearer photo. Thank you! 🎸`)
}

function BidLost(chatId, bandName, slotDate, slotTime, reason) {
  sendMessage(chatId,
    `❌ <b>Bid Not Successful</b>\n\nHi ${bandName}, your bid for <b>${formatDate(slotDate)} ${formatTime(slotTime)}</b> was unsuccessful.\n\nReason: <b>${reason}</b>\n\nBetter luck next week! 🎸`)
}

function AdminNewUserPending(chatId, username, telegramId) {
  sendMessage(chatId,
    `🔔 <b>New User Pending Approval!</b>\n\n<b>${username}</b> (Telegram ID ${telegramId}) has signed up and is waiting for approval.\n\nPlease open the admin panel to approve or reject.`)
}

function AdminRunAllocationReminder(chatId) {
  sendMessage(chatId,
    `🎯 <b>Time to Run Allocation!</b>\n\nThe bidding window has just closed. Please log in to the admin panel and run the allocation algorithm to assign slots for next week.`)
}

module.exports = {
  bot,
  sendMessage,
  BiddingOpen,
  BiddingDeadlineReminder,
  SlotConfirmed,
  ConfirmationReminder,
  SlotReleased,
  BookingOpen,
  SlotDisplaced,
  SlotReminder,
  Dehumidifier,
  DehumidifierBump,
  AdminSlotReleased,
  AdminDehumidifierMissing,
  AdminNewUserPending,
  AccountApproved,
  BandSlotConfirmedMember,
  PoolSlotAvailable,
  IndividualBookingConfirmed,
  DayBeforeReminder,
  BookingCancelled,
  HumidifierFlagged,
  BidLost,
  AdminRunAllocationReminder
}
