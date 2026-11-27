'use strict'

// A fresh room per session on a Jitsi instance. THIS IS THE FREE PATH: no account, no
// API call, no credentials, no quota, no per-seat licence. A Jitsi room comes into
// existence the moment someone opens its URL, so "creating" one is just minting a name —
// which is why this provider cannot fail and cannot be rate limited.
//
// The room name IS the access control. There is no guest list, no knocking and no host
// approval, so a readable name like "ailernova-class-10-maths" would let anyone who
// guesses the pattern walk into a live class. The name therefore carries 128 bits of
// randomness; nothing about the class is encoded in it.
//
// What you give up against Google Meet: no recording on the public meet.jit.si instance,
// 8x8 branding, and no uptime guarantee. Self-hosting Jitsi removes all three and still
// costs no per-seat fee — JITSI_HOST is all that would change.

const crypto = require('crypto')
const { config } = require('../../../config/env')

const name = 'jitsi'

async function createRoom() {
  const host = String(config.meetings.jitsiHost || 'meet.jit.si')
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
  // Prefix is cosmetic (it shows in the URL and in Jitsi's own UI); the entropy after it
  // is what actually protects the room.
  const room = 'ailernova-' + crypto.randomBytes(16).toString('hex')
  return { provider: name, joinUrl: 'https://' + host + '/' + room, providerRef: room }
}

module.exports = { name, createRoom }
