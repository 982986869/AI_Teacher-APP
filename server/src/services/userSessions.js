'use strict'

const bcrypt = require('bcryptjs')
const db = require('../config/database')

// Tokens are stateless, so a password change ends the old ones by time: anything issued
// before `sessions_valid_from` is refused. `iat` is in whole seconds, hence the floor.
// ponytail: a token issued in the same second as the change survives; use a version
// counter in the token if that second ever matters.
function isRevoked(decoded, validFrom) {
  if (!validFrom) return false
  return !(decoded.iat >= Math.floor(new Date(validFrom).getTime() / 1000))
}

// The one place a password is replaced: new hash, every older sign-in ended, every
// unused reset code or link spent.
async function setPassword(userId, password) {
  const hash = await bcrypt.hash(password, 12) // same cost as registration
  // This process's clock, not the database's: it is the one that stamps `iat`, and a
  // database running ahead would refuse the token issued right after the change.
  await db.$executeRawUnsafe(
    `UPDATE "users" SET "passwordHash" = $1, "updatedAt" = now(), "sessions_valid_from" = $3::timestamptz
      WHERE id = $2::uuid`,
    hash, userId, new Date().toISOString(),
  )
  await db.$executeRawUnsafe(
    `UPDATE "password_reset_tokens" SET "usedAt" = now() WHERE "userId" = $1::uuid AND "usedAt" IS NULL`, userId,
  )
  require('../realtime').disconnectUser(userId) // here, not at the top: realtime requires this file
}

module.exports = { isRevoked, setPassword }
