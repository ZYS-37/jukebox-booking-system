const { changeBooking } = require('../booking/service')
const releaseBandBooking = ({ bookingId, actorId, reason }) =>
  changeBooking({ bookingId, actorId, reason, action: 'release' })
module.exports = { releaseBandBooking }
