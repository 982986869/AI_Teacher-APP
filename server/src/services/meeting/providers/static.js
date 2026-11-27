'use strict'

// One standing room for every session — today's behaviour, kept as a named provider so
// that "do nothing" is an explicit choice rather than the absence of one, and so the
// default stays byte-for-byte what this server did before the provider layer existed.
//
// Its flaw is the reason this layer exists. Everyone who clicks lands in the SAME room,
// so two classes at once collide; and with the placeholder default
// https://meet.google.com/new each click opens a DIFFERENT fresh meeting, so the teacher
// and the student never meet at all. Fine for one demo, wrong for a timetable.

const { config } = require('../../../config/env')

const name = 'static'

// No account, no network call, nothing to fail — so this provider never throws except
// when it has not been told which room to hand out.
async function createRoom() {
  const url = config.meetings.staticLink || config.trial.meetLink
  if (!url) {
    const e = new Error('MEET_PROVIDER=static needs MEET_STATIC_LINK (or TRIAL_MEET_LINK) set to a room URL')
    e.code = 'MEETING_PROVIDER_UNCONFIGURED'
    throw e
  }
  return { provider: name, joinUrl: url, providerRef: null }
}

module.exports = { name, createRoom }
