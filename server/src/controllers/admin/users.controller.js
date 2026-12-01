'use strict'

const bcrypt = require('bcryptjs')
const db = require('../../config/database')
const ApiResponse = require('../../utils/ApiResponse')
const { AppError } = require('../../middleware/errorHandler')
const audit = require('../../services/admin/audit.service')
const { ROLES, ROLE_LABELS, hasPermission } = require('../../services/admin/permissions')
const { studentSnapshot } = require('../../services/admin/studentSnapshot')
const { GRACE_PERIOD_DAYS, daysLeft } = require('../../services/accountDeletion')
const { ACCOUNT_TYPES } = require('../../services/personalization/validateProfile')

const num = (v) => Number(v) || 0
// deleted_at is here so the Deleted filter can be ordered by it: the queue is worked
// oldest-first, and "how long has this one been waiting" is the only useful sort for it.
const SORTABLE = { createdAt: '"createdAt"', name: 'name', email: 'email', grade: 'grade', deletedAt: 'deleted_at' }

// GET /api/admin/users?search=&role=&class=&status=&page=&pageSize=&sort=&dir=
async function list(req, res, next) {
  try {
    const { search, role, class: klass, status, sort = 'createdAt', dir = 'desc' } = req.query
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1)
    const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 20, 1), 100)

    const conds = []
    const params = []
    const bind = (v) => { params.push(v); return `$${params.length}` }

    if (search) {
      const p = bind(`%${String(search).trim()}%`)
      conds.push(`(name ILIKE ${p} OR email ILIKE ${p} OR phone ILIKE ${p})`)
    }
    // role filter maps to account_type; 'admin' means any admin_role.
    if (role === 'admin') conds.push('admin_role IS NOT NULL')
    else if (role === 'student') conds.push(`COALESCE(account_type,'student') = 'student'`)
    else if (role === 'parent' || role === 'teacher') conds.push(`account_type = ${bind(role)}`)

    // Class filter is CANONICAL: match any raw grade whose first 1–2 digits equal the selected
    // class number (so "11", "Class 11", "11 PCM" all match Class 11). Falls back to exact match
    // for a non-numeric value.
    if (klass != null && String(klass) !== '') {
      const n = parseInt(String(klass).match(/\d{1,2}/)?.[0], 10)
      if (Number.isFinite(n)) conds.push(`substring(grade from '\\d{1,2}')::int = ${bind(n)}`)
      else conds.push(`grade = ${bind(String(klass))}`)
    }
    // A self-deleted account deliberately keeps is_active = true — that column means
    // "staff suspended this person", which is a different thing. So without the filter
    // below it would sit in the Active list looking exactly like a live student. It used
    // to be spottable by its mangled email address; now that deletion leaves the address
    // intact, nothing gives it away. Deleted accounts are their own filter and appear
    // under no other.
    if (status === 'deleted') conds.push('is_deleted = true')
    else {
      conds.push('is_deleted = false')
      if (status === 'active') conds.push('is_active = true')
      else if (status === 'deactivated') conds.push('is_active = false')
    }

    const whereSql = conds.length ? 'WHERE ' + conds.join(' AND ') : ''
    const orderCol = SORTABLE[sort] || '"createdAt"'
    const orderDir = String(dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC'
    const offset = (page - 1) * pageSize

    const countRow = await db.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "users" ${whereSql}`, ...params)
    const total = num(countRow && countRow[0] && countRow[0].n)

    const rows = await db.$queryRawUnsafe(
      `SELECT id::text AS id, name, email, phone, grade, board, stream,
              COALESCE(account_type,'student') AS "accountType", role::text AS role,
              admin_role AS "adminRole", is_active AS "isActive", access_level AS "accessLevel",
              linked_student_id::text AS "linkedStudentId", "createdAt",
              is_deleted AS "isDeleted", deleted_at AS "deletedAt"
         FROM "users" ${whereSql}
        ORDER BY ${orderCol} ${orderDir} NULLS LAST
        LIMIT ${pageSize} OFFSET ${offset}`,
      ...params,
    )

    return ApiResponse.success(res, {
      // The countdown is derived here rather than in SQL so the console and the digest
      // email cannot drift apart — both read it from services/accountDeletion.
      rows: rows.map((r) => (r.isDeleted ? { ...r, daysLeft: daysLeft(r.deletedAt) } : r)),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    })
  } catch (err) { next(err) }
}

// GET /api/admin/users/:id — profile + progress snapshot (reuses learner tables).
async function detail(req, res, next) {
  try {
    const id = req.params.id
    const rows = await db.$queryRawUnsafe(
      `SELECT id::text AS id, name, email, phone, grade, board, stream, language, school,
              COALESCE(account_type,'student') AS "accountType", role::text AS role,
              admin_role AS "adminRole", is_active AS "isActive", deactivated_at AS "deactivatedAt",
              access_level AS "accessLevel",
              linked_student_id::text AS "linkedStudentId", provider::text AS provider, "createdAt"
         FROM "users" WHERE id = $1::uuid LIMIT 1`,
      id,
    )
    const user = rows && rows[0]
    if (!user) throw new AppError('User not found', 404)

    // Progress snapshot via the shared helper (same logic the Parents view uses).
    const snap = await studentSnapshot(id)
    return ApiResponse.success(res, { user, ...snap })
  } catch (err) { next(err) }
}

async function loadUserOr404(id) {
  const rows = await db.$queryRawUnsafe(
    `SELECT id::text AS id, name, email, role::text AS role, admin_role AS "adminRole", is_active AS "isActive",
            access_level AS "accessLevel"
       FROM "users" WHERE id = $1::uuid LIMIT 1`, id)
  const user = rows && rows[0]
  if (!user) throw new AppError('User not found', 404)
  return user
}

// PATCH /api/admin/users/:id/role  { adminRole: null | 'admin' | ... }  (users.role)
async function setRole(req, res, next) {
  try {
    const target = await loadUserOr404(req.params.id)
    let { adminRole } = req.body
    if (adminRole === '' || adminRole === undefined) adminRole = null
    if (adminRole !== null && !ROLES.includes(adminRole)) throw new AppError('Invalid admin role', 422)

    // Only super_admin may grant/revoke super_admin, or manage other admins' roles.
    if ((adminRole === 'super_admin' || target.adminRole === 'super_admin') && req.admin.role !== 'super_admin') {
      throw new AppError('Only a Super Admin can manage Super Admin roles', 403)
    }
    if (target.id === req.admin.id && adminRole !== 'super_admin' && target.adminRole === 'super_admin') {
      throw new AppError('You cannot remove your own Super Admin role', 422)
    }

    // $2 is cast to ::text explicitly: when revoking (adminRole = null) Postgres
    // otherwise cannot infer the parameter's type (42P08) since it appears both as an
    // assignment value and inside CASE WHEN $2 IS NOT NULL.
    await db.$executeRawUnsafe(
      `UPDATE "users" SET admin_role = $2::text, role = CASE WHEN $2::text IS NOT NULL THEN 'ADMIN'::"UserRole" ELSE role END
         WHERE id = $1::uuid`,
      target.id, adminRole,
    )
    await audit.record(req, {
      module: 'users', action: 'role.change', targetType: 'user', targetId: target.id, targetLabel: target.email,
      before: { adminRole: target.adminRole }, after: { adminRole },
    })
    return ApiResponse.success(res, { id: target.id, adminRole }, 'Role updated')
  } catch (err) { next(err) }
}

// POST /api/admin/users/teachers  { name, email }  (users.role)
//
// Hire a teacher. Covers both cases an operator actually meets:
//
//   the person has no account   -> one is created, already a teacher, with a temporary
//                                  password shown once so it can be handed over.
//   the person already has one  -> that account is promoted. NOT a second account:
//                                  two rows for one human means two rooms, two
//                                  timetables, and lessons that land on the wrong one.
//
// Same permission and the same audit entry as setAccountType, because it IS that act —
// it just also creates the row when there is nothing to promote.
async function createTeacher(req, res, next) {
  try {
    const name = String(req.body.name || '').trim()
    const email = String(req.body.email || '').trim().toLowerCase()
    // Optional. An admin setting it can tell the teacher the password in the same
    // breath; leaving it blank keeps the generated one, which is better when the admin
    // and the teacher are not in the same room.
    const chosen = req.body.password ? String(req.body.password) : ''
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError('A valid email address is required', 422)
    if (!name) throw new AppError('A name is required — it is what students see on their timetable', 422)
    // Same floor as the password reset, so a teacher's account cannot be weaker than
    // any other account on the system.
    if (chosen && chosen.length < 8) throw new AppError('A password must be at least 8 characters', 422)

    const existing = await db.$queryRawUnsafe(
      `SELECT id::text AS id, name, email, account_type, admin_role, deleted_at
         FROM "users" WHERE lower(email) = $1 LIMIT 1`, email)
    const found = existing[0]

    if (found) {
      if (found.deleted_at) throw new AppError(`${email} belongs to a deleted account. Restore it first.`, 409)
      if (found.account_type === 'teacher') {
        return ApiResponse.success(res, { id: found.id, email: found.email, created: false, promoted: false },
          `${found.email} is already a teacher.`)
      }
      await db.$executeRawUnsafe(`UPDATE "users" SET account_type = 'teacher' WHERE id = $1::uuid`, found.id)
      await audit.record(req, {
        module: 'users', action: 'account-type.change', targetType: 'user', targetId: found.id,
        targetLabel: found.email, before: { accountType: found.account_type }, after: { accountType: 'teacher' },
      })
      return ApiResponse.success(res, { id: found.id, email: found.email, created: false, promoted: true },
        `${found.email} already had an account — promoted it to teacher rather than creating a second one.`)
    }

    // role stays STUDENT: that enum means "is this an admin", and a teacher is not one.
    // account_type is what marks them as teaching staff — the same thing deriveScope reads.
    const temp = chosen || (Math.random().toString(36).slice(2, 10) + 'A1')
    const hash = await bcrypt.hash(temp, 12)
    const rows = await db.$queryRawUnsafe(
      `INSERT INTO "users" (id, name, email, "passwordHash", role, account_type, "createdAt", "updatedAt")
       VALUES (gen_random_uuid(), $1, $2, $3, 'STUDENT', 'teacher', now(), now())
       RETURNING id::text AS id, name, email`, name, email, hash)

    await audit.record(req, {
      module: 'users', action: 'teacher.create', targetType: 'user', targetId: rows[0].id,
      targetLabel: email, after: { name, email, accountType: 'teacher' },
    })

    // A password the admin chose is already known to them, so echoing it back would
    // only put it on another screen. Only a GENERATED one is returned, and only once —
    // it is stored as a hash and cannot be read back.
    return ApiResponse.created(res,
      { id: rows[0].id, email, created: true, temporaryPassword: chosen ? undefined : temp },
      chosen
        ? `${email} created as a teacher with the password you set.`
        : `${email} created as a teacher. Give them the temporary password — it is not shown again.`)
  } catch (err) { next(err) }
}

// PATCH /api/admin/users/:id/account-type  { accountType }  (users.role)
//
// The ONLY way to make someone a teacher.
//
// It used to be self-service: the profile patch accepted accountType from the client
// and 'teacher' was in the allowed set, so anyone could grant it to themselves. That is
// not a preference, it is a privilege — deriveScope gives a teacher accessLevel 'full',
// which is every paid lesson for nothing, plus the teacherOnly routes and, with the
// teacher dashboard, other people's children's names and the links to their lessons.
//
// Gated on users.role rather than users.edit: granting teaching staff access is the
// same KIND of act as granting an admin role, and should need the same permission.
async function setAccountType(req, res, next) {
  try {
    const target = await loadUserOr404(req.params.id)
    const accountType = String(req.body.accountType || '').toLowerCase()
    if (!ACCOUNT_TYPES.has(accountType)) {
      throw new AppError(`accountType must be one of ${[...ACCOUNT_TYPES].join(', ')}`, 422)
    }

    // Demoting a teacher who still has lessons in the diary would leave those lessons
    // pointing at someone who can no longer open them. Say so rather than discovering
    // it when a child sits in an empty room.
    if (target.accountType === 'teacher' && accountType !== 'teacher') {
      const [{ n }] = await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM "sessions"
          WHERE teacher_id = $1::uuid AND deleted_at IS NULL
            AND status = 'scheduled' AND starts_at > now()`, target.id)
      if (n > 0) {
        throw new AppError(
          `${target.email} still has ${n} upcoming lesson(s). Reassign or cancel them before removing the teacher role.`, 409)
      }
    }

    await db.$executeRawUnsafe(
      `UPDATE "users" SET account_type = $2 WHERE id = $1::uuid`, target.id, accountType)

    await audit.record(req, {
      module: 'users', action: 'account-type.change', targetType: 'user', targetId: target.id,
      targetLabel: target.email,
      before: { accountType: target.accountType }, after: { accountType },
    })

    // Named explicitly in the message, because granting 'teacher' also silently grants
    // full content access, and an operator clicking "Make teacher" to let someone set
    // homework should know they have also just given away the paid plan.
    const note = accountType === 'teacher'
      ? ' This also gives them full content access, as staff.'
      : ''
    return ApiResponse.success(res, { id: target.id, accountType }, `Account type set to ${accountType}.${note}`)
  } catch (err) { next(err) }
}

// POST /api/admin/users/:id/reset-password  { password? }  (users.password)
async function resetPassword(req, res, next) {
  try {
    const target = await loadUserOr404(req.params.id)
    const password = req.body.password && String(req.body.password)
    if (password && password.length < 8) throw new AppError('Password must be at least 8 characters', 422)

    // If no password supplied, generate a temporary one and return it once.
    const temp = password || Math.random().toString(36).slice(2, 10) + 'A1'
    const hash = await bcrypt.hash(temp, 12)
    await db.$executeRawUnsafe(`UPDATE "users" SET "passwordHash" = $2 WHERE id = $1::uuid`, target.id, hash)

    await audit.record(req, {
      module: 'users', action: 'password.reset', targetType: 'user', targetId: target.id, targetLabel: target.email,
    })
    return ApiResponse.success(res, { id: target.id, temporaryPassword: password ? undefined : temp }, 'Password reset')
  } catch (err) { next(err) }
}

// PATCH /api/admin/users/:id/status  { isActive: bool }  (users.edit)
async function setStatus(req, res, next) {
  try {
    const target = await loadUserOr404(req.params.id)
    const isActive = req.body.isActive === true || req.body.isActive === 'true'

    if (target.id === req.admin.id && !isActive) throw new AppError('You cannot deactivate your own account', 422)
    if (target.adminRole === 'super_admin' && !isActive && req.admin.role !== 'super_admin') {
      throw new AppError('Only a Super Admin can deactivate a Super Admin', 403)
    }

    await db.$executeRawUnsafe(
      `UPDATE "users" SET is_active = $2, deactivated_at = CASE WHEN $2 THEN NULL ELSE now() END WHERE id = $1::uuid`,
      target.id, isActive,
    )
    await audit.record(req, {
      module: 'users', action: isActive ? 'reactivate' : 'deactivate', targetType: 'user',
      targetId: target.id, targetLabel: target.email, before: { isActive: target.isActive }, after: { isActive },
    })
    return ApiResponse.success(res, { id: target.id, isActive }, isActive ? 'User reactivated' : 'User deactivated')
  } catch (err) { next(err) }
}

// DELETE /api/admin/users/:id  (users.delete)
async function remove(req, res, next) {
  try {
    const target = await loadUserOr404(req.params.id)
    if (target.id === req.admin.id) throw new AppError('You cannot delete your own account', 422)
    if (target.adminRole === 'super_admin') throw new AppError('A Super Admin account cannot be deleted', 403)

    // A student who deleted their own account was told by email, to the day, when their
    // data would be removed — and until that day the account is still theirs to reclaim.
    // Nothing may take it before then, staff included, or the promise is only a habit.
    //
    // Read raw because is_deleted/deleted_at sit outside the generated Prisma client.
    // Accounts that were never self-deleted have is_deleted = false and fall straight
    // through, which is what keeps the ordinary "remove a spam signup" use working.
    const state = await db.$queryRawUnsafe(
      'SELECT is_deleted, deleted_at FROM "users" WHERE id = $1::uuid LIMIT 1', target.id,
    )
    const left = state && state[0] && state[0].is_deleted ? daysLeft(state[0].deleted_at) : 0
    if (left > 0) {
      throw new AppError(
        `This account is inside its ${GRACE_PERIOD_DAYS}-day recovery window. It can be removed in ${left} day${left === 1 ? '' : 's'}.`,
        409,
      )
    }

    // FK cascades (lessons, brain_gym_sessions, …) remove owned learner data.
    await db.$executeRawUnsafe(`DELETE FROM "users" WHERE id = $1::uuid`, target.id)
    await audit.record(req, {
      module: 'users', action: 'delete', targetType: 'user', targetId: target.id, targetLabel: target.email,
      before: { name: target.name, email: target.email },
    })
    return ApiResponse.success(res, { id: target.id }, 'User deleted')
  } catch (err) { next(err) }
}

// PATCH /api/admin/users/:id/access  (users.edit)
//
// The content paywall's only write. 'free' sees Brain Gym, the Arena and the Home
// dashboard; 'full' sees everything (middleware/auth.js requireFullAccess).
//
// Called from two places — the student's profile and an unlock ticket in the support
// console — deliberately the same endpoint, so granting from a ticket cannot drift
// from granting from a profile, and both land in the audit log identically.
async function setAccess(req, res, next) {
  try {
    const target = await loadUserOr404(req.params.id)
    const level = String(req.body.accessLevel || '').toLowerCase()
    if (level !== 'free' && level !== 'full') {
      throw new AppError("accessLevel must be 'free' or 'full'", 422)
    }

    // Staff resolve to 'full' in deriveScope regardless of this column, so writing it
    // for them would record a change that has no effect — and read back later as if
    // an admin had been restricted when they never were.
    if (target.adminRole) {
      throw new AppError('Staff accounts are not content-gated', 422)
    }

    const before = String(target.accessLevel || target.access_level || 'free').toLowerCase()
    await db.$executeRawUnsafe(
      `UPDATE "users" SET access_level = $2 WHERE id = $1::uuid`,
      target.id, level,
    )
    await audit.record(req, {
      module: 'users', action: level === 'full' ? 'grant_access' : 'revoke_access', targetType: 'user',
      targetId: target.id, targetLabel: target.email, before: { accessLevel: before }, after: { accessLevel: level },
    })
    return ApiResponse.success(res, { id: target.id, accessLevel: level },
      level === 'full' ? 'Full access granted' : 'Access set to free')
  } catch (err) { next(err) }
}

// GET /api/admin/users/meta — filter facets (classes, roles) for the UI.
async function meta(req, res, next) {
  try {
    // CANONICAL classes: collapse raw grade strings ("11", "Class 11", "11 PCM") to distinct
    // class numbers 1..12 so the UI never shows duplicates. Returned as { value, label }.
    const rows = await db.$queryRawUnsafe(
      `SELECT DISTINCT substring(grade from '\\d{1,2}')::int AS n
         FROM "users"
        WHERE grade ~ '\\d' AND substring(grade from '\\d{1,2}')::int BETWEEN 1 AND 12
        ORDER BY n`,
    ).catch(() => [])
    return ApiResponse.success(res, {
      classes: rows.map((r) => ({ value: r.n, label: `Class ${r.n}` })),
      adminRoles: ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] })),
      accountTypes: ['student', 'parent', 'teacher'],
    })
  } catch (err) { next(err) }
}

module.exports = { list, detail, setRole, setAccountType, createTeacher, resetPassword, setStatus, setAccess, remove, meta }
