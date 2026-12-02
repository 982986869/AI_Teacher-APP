'use strict'
// The human teacher's dashboard (/api/teaching) and the student's homework (/api/homework).
// Thin: the service owns the queries and the ownership rules.

const ApiResponse = require('../utils/ApiResponse')
const { AppError } = require('../middleware/errorHandler')
const { teachingService } = require('../services/teaching/teaching.service')
const { uploadImage } = require('../services/storage')
const notify = require('../services/sessionNotify.service')
const calendarInvite = require('../services/calendarInvite.service')
const audit = require('../services/admin/audit.service')

// Photos a phone camera or gallery gives us. (HEIC is converted to JPEG by the picker.)
const PHOTO_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp'])

const wrap = (fn) => async (req, res, next) => {
  try { return await fn(req, res) } catch (e) { return next(e) }
}

// ── teacher ─────────────────────────────────────────────────────────────────────
const dashboard = wrap(async (req, res) =>
  ApiResponse.success(res, await teachingService.dashboard(req.user.id)))

// The same lessons the admin's Schedule Call shows for this teacher. ?from=&to= (IST days).
const calendar = wrap(async (req, res) =>
  ApiResponse.success(res, await teachingService.calendar(req.user.id, { from: req.query.from, to: req.query.to })))

// { startsAt, reason } — moves one of the teacher's own lessons straight away (no admin
// approval, no cut-off), then tells the student, their parents and the teacher by email,
// re-queues the 10-minute reminder and moves the Google Calendar entry. The admin sees
// the new time on Schedule Call and the move in the audit log.
const reschedule = wrap(async (req, res) => {
  const me = req.user
  const out = await teachingService.reschedule(me.id, req.params.id, req.body, new Date(), { teacherName: me.name || null })

  // In the admin's audit log, with the teacher as the actor. Best-effort (audit never throws).
  await audit.record({ admin: { id: me.id, name: me.name, email: me.email, role: 'teacher' }, headers: req.headers, socket: req.socket }, {
    module: 'sessions', action: 'reschedule', targetType: 'session', targetId: out.lesson.id, targetLabel: out.label,
    before: { startsAt: out.previousStartsAt }, after: { startsAt: out.lesson.startsAt, reason: out.reason },
  })

  // The mail and the calendar entry are consequences of the move: if either is briefly
  // unavailable the lesson has still moved, and the reply says what happened to them.
  let mail = { queued: false, reason: 'no student on this lesson' }
  if (out.studentId) {
    try {
      const r = await notify.onRescheduled(out.lesson.id, out.previousStartsAt, {
        reason: out.reason, movedByRole: 'teacher', movedByName: me.name || null,
      })
      mail = { queued: !!(r && r.ok), reason: r && !r.ok ? r.reason : undefined }
    } catch (e) {
      console.warn('[teaching] moved but could not queue mail: ' + e.message)
      mail = { queued: false, reason: 'mail queue unavailable' }
    }
    if (calendarInvite.configured()) {
      try { await calendarInvite.sync(out.lesson.id) } catch (e) { console.warn('[teaching] could not move the calendar entry: ' + e.message) }
    }
  }
  return ApiResponse.success(res, { lesson: out.lesson, previousStartsAt: out.previousStartsAt, mail }, 'Lesson moved.')
})

const myClass = wrap(async (req, res) =>
  ApiResponse.success(res, { students: await teachingService.myClass(req.user.id) }))

const listHomework = wrap(async (req, res) =>
  ApiResponse.success(res, { homework: await teachingService.listHomework(req.user.id, { assignmentId: req.query.assignmentId }) }))

const giveHomework = wrap(async (req, res) =>
  ApiResponse.created(res, { homework: await teachingService.giveHomework(req.user.id, req.body) }, 'Homework given.'))

const editHomework = wrap(async (req, res) =>
  ApiResponse.success(res, { homework: await teachingService.editHomework(req.user.id, req.params.id, req.body) }))

// { comment } marks it checked; { uncheck: true } takes the check back.
const checkHomework = wrap(async (req, res) =>
  ApiResponse.success(res, { homework: await teachingService.checkHomework(req.user.id, req.params.id, req.body) }))

// ── student ─────────────────────────────────────────────────────────────────────
// The student's own classes: teacher, subject, room link and next class (Join on Home).
const myClasses = wrap(async (req, res) =>
  ApiResponse.success(res, { classes: await teachingService.studentClasses(req.user.id) }))

const myHomework = wrap(async (req, res) =>
  ApiResponse.success(res, { homework: await teachingService.studentHomework(req.user.id) }))

// { note, images } — hands the work in (and marks it done).
const submitHomework = wrap(async (req, res) =>
  ApiResponse.success(res, { homework: await teachingService.submitHomework(req.user.id, req.params.id, req.body) }, 'Homework submitted.'))

// One photo (multipart `file`) → { url }, for homework (a teacher's worksheet or a
// student's work). Teachers, and students who have a teacher, only.
const uploadPhoto = wrap(async (req, res) => {
  if (!req.file) throw new AppError('Choose a photo to upload.', 422)
  const mime = String(req.file.mimetype || '').toLowerCase()
  if (!PHOTO_MIME.has(mime)) throw new AppError('Only JPG, PNG or WebP photos can be added.', 415)
  const role = req.scope && req.scope.role
  if (!(await teachingService.mayUpload(req.user.id, role))) throw new AppError('Photos can be added to homework from a teacher only.', 403)
  const url = await uploadImage(req.file.buffer, { contentType: mime, originalName: req.file.originalname, folder: 'homework' })
  return ApiResponse.created(res, { url }, 'Photo added.')
})

const markDone = wrap(async (req, res) =>
  ApiResponse.success(res, { homework: await teachingService.markHomework(req.user.id, req.params.id, true) }))

const markNotDone = wrap(async (req, res) =>
  ApiResponse.success(res, { homework: await teachingService.markHomework(req.user.id, req.params.id, false) }))

module.exports = { dashboard, calendar, reschedule, myClass, listHomework, giveHomework, editHomework, checkHomework, myClasses, myHomework, submitHomework, uploadPhoto, markDone, markNotDone }
