'use strict'

// AI vars (ANTHROPIC_API_KEY, AI_LESSON_MODEL, AI_DOUBT_MODEL) are validated
// lazily at call time so the server starts without AI credentials configured.
const REQUIRED = [
  'DATABASE_URL',
  'JWT_SECRET',
]

function validateEnv() {
  const missing = REQUIRED.filter((key) => !process.env[key])
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}\n` +
      'Copy server/.env.example → server/.env and fill in the values.'
    )
  }
  // CORS cannot be wildcarded alongside credentials: true. Unset in production now means
  // "deny cross-origin" rather than the old "*", which is a real tightening — but NOT a
  // boot failure, because the native app and the admin portal's server-side rewrite send
  // no Origin header and are unaffected by CORS either way. Warn loudly so a genuinely
  // browser-based caller isn't left guessing why it is being blocked.
  if (process.env.NODE_ENV === 'production' && !process.env.ALLOWED_ORIGINS) {
    console.warn(
      '[config] ALLOWED_ORIGINS is unset in production — cross-origin browser requests\n' +
      '         will be denied. The native app and the admin portal (server-side rewrite)\n' +
      '         send no Origin header, so they are unaffected. Set ALLOWED_ORIGINS to a\n' +
      '         comma-separated list (e.g. https://admin.ailernova.com) if a browser needs\n' +
      '         to call this API directly. It can no longer be "*": that is invalid\n' +
      '         alongside credentials: true and browsers reject it.'
    )
  }
}

const config = {
  port: parseInt(process.env.PORT, 10) || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  isDev: process.env.NODE_ENV !== 'production',

  // Where this API is reachable from the public internet. Links in outgoing mail have
  // to be absolute, and a request's own Host header cannot be trusted to build one:
  // the caller controls it and the result ends up in somebody's inbox.
  //
  // APP_PUBLIC_URL is the same variable the password-reset link is built from
  // (controllers/passwordReset), deliberately — one address for every link this server
  // mails, so a deploy cannot get one of them right and the other wrong.
  publicUrl: (process.env.APP_PUBLIC_URL || 'http://localhost:5000').replace(/[/]+$/, ''),

  // Where the daily "these accounts are ready to delete" digest goes. Staff, not a
  // student, so the address is configuration rather than a row in the database.
  adminAlertEmail: process.env.ADMIN_ALERT_EMAIL,

  // Shared secret for the scheduled-job endpoints (routes/jobs.js), which an external
  // cron service calls because nothing in this process can reliably schedule itself on
  // a host that sleeps. Unset means those endpoints refuse outright rather than run open.
  jobsSecret: process.env.JOBS_SECRET,

  // Free demo-class booking (controllers/trialBooking). One standing Google Meet room
  // for every demo — a link per booking would need the Calendar API and a service
  // account.
  //
  // PLACEHOLDER DEFAULT (2026-09-19, "kuch bhi daal do abhi ke liye"): until the team
  // creates a standing room and sets TRIAL_MEET_LINK on Render, the emailed link is
  // Google's "new meeting" URL. It works — it opens a fresh meeting for whoever clicks
  // it — but the parent and the mentor would land in DIFFERENT meetings, so the mentor
  // must send the real room link before the class. Replace as soon as a room exists.
  trial: {
    meetLink: (process.env.TRIAL_MEET_LINK || 'https://meet.google.com/new').trim(),
    // The sender parents see. Empty means "same as MAIL_FROM" — the address that is
    // already verified in Brevo and that forgot-password mails go out from. Set only
    // if a separate (verified) desk address is wanted.
    mailFrom: (process.env.TRIAL_MAIL_FROM || '').trim(),
    // Where the team copy of every booking goes.
    notifyEmail: (process.env.TRIAL_NOTIFY_EMAIL || 'kids@ailernova.com').trim(),
  },

  // Live-class meeting rooms (services/meeting). ONE switch picks who mints them, so
  // moving from the free path to paid Google Workspace is a config change at deploy time
  // and NOT a code change — which is the whole requirement this block exists to satisfy.
  //
  //   static — one standing room for everything. No account. This is the pre-existing
  //            behaviour and stays the default, so an existing deploy that sets nothing
  //            behaves exactly as it did before this block was added.
  //   jitsi  — a fresh room per session on meet.jit.si. FREE: no account, no API call,
  //            no credentials, no quota, no per-seat licence. No recording, though.
  //   google — Google Meet via the Meet REST API. Needs a PAID Workspace domain and a
  //            service account with domain-wide delegation. 10 rooms/min per identity,
  //            100/min per project, no daily cap. Recording needs Business Standard.
  //
  // MEET_FALLBACK is the safety valve for "the limit was reached": if `google` is
  // throttled (HTTP 429) or its key is wrong, mint the room with this provider instead so
  // the class still happens. Unset means fail loudly rather than silently downgrade —
  // which is the right default, because a fallback room is NOT recorded.
  //
  // Upgrade day is four lines, no migration and no deploy of code:
  //   MEET_PROVIDER=google
  //   GOOGLE_MEET_SA_KEY=<base64 service-account json>
  //   GOOGLE_MEET_IMPERSONATE=classes@ailernova.in
  //   MEET_FALLBACK=jitsi
  meetings: {
    provider: (process.env.MEET_PROVIDER || 'static').trim(),
    fallback: (process.env.MEET_FALLBACK || '').trim(),
    // Only read by the `static` provider; falls back to the trial room above so there is
    // exactly one place a standing link can come from.
    staticLink: (process.env.MEET_STATIC_LINK || '').trim(),
    // Swap for a self-hosted Jitsi (e.g. meet.ailernova.in) to drop the public instance's
    // branding and get recording back without a per-seat licence.
    jitsiHost: (process.env.JITSI_HOST || 'meet.jit.si').trim(),
    google: {
      // Service-account JSON: base64 (preferred — survives env-var newline mangling) or
      // raw JSON. NOT an "API key"; the Meet API only accepts user authentication, which
      // a service account reaches via domain-wide delegation.
      key: (process.env.GOOGLE_MEET_SA_KEY || '').trim(),
      // The Workspace user the service account impersonates. It owns every room it
      // creates, and every recording lands in ITS Drive — so this is also the account
      // whose storage pool to watch.
      impersonate: (process.env.GOOGLE_MEET_IMPERSONATE || '').trim(),
    },
    // MEET_PROVIDER=gcal. A Google Calendar event per class, with the Meet link Google
    // attaches to it. Needs NO paid Workspace: a refresh token for one ordinary Google
    // account is the whole credential.
    //
    // Set the Cloud project's user type to PERSONAL, not Testing. Google's own wording:
    // Personal projects are "not subject to the OAuth user cap or 7-day test user token
    // expiration" and "do not require OAuth app verification". A Testing-mode project
    // expires this refresh token every 7 days, and rooms then stop appearing with no
    // obvious cause. Personal is also a ONE-WAY choice — a project set to Personal
    // "cannot be changed to External or Internal" — so if teachers ever need to connect
    // their OWN Google accounts, that needs a second Cloud project.
    gcal: {
      clientId: (process.env.GOOGLE_CALENDAR_CLIENT_ID || '').trim(),
      clientSecret: (process.env.GOOGLE_CALENDAR_CLIENT_SECRET || '').trim(),
      // Obtained once, by hand, from the consent flow. This is the credential — treat it
      // like a password; it does not expire on a Personal-type project.
      refreshToken: (process.env.GOOGLE_CALENDAR_REFRESH_TOKEN || '').trim(),
      // Which calendar the classes land in. 'primary' is the signed-in account's own.
      calendarId: (process.env.GOOGLE_CALENDAR_ID || 'primary').trim(),
      timezone: (process.env.GOOGLE_CALENDAR_TZ || 'Asia/Kolkata').trim(),
      // Minutes before the class that Google mails the attendees. This is what makes the
      // reminder cron optional rather than required.
      reminderMin: parseInt(process.env.GOOGLE_CALENDAR_REMINDER_MIN || '10', 10) || 10,
    },
  },

  auth: {
    jwtSecret: process.env.JWT_SECRET,
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },

  // Google OAuth. Any of these client IDs is accepted as a valid ID-token
  // audience (web for Android idTokens, plus native iOS/Android client IDs).
  google: {
    clientIds: [
      process.env.GOOGLE_WEB_CLIENT_ID,
      process.env.GOOGLE_IOS_CLIENT_ID,
      process.env.GOOGLE_ANDROID_CLIENT_ID,
    ].filter(Boolean),
  },

  // SMS / phone-OTP (MSG91). When authKey + templateId are present, real OTP
  // SMS are sent and verified via MSG91; otherwise the dev/local OTP path is
  // used (the code is returned to the client as devOtp in development).
  sms: {
    provider: 'msg91',
    authKey: process.env.MSG91_AUTH_KEY,
    templateId: process.env.MSG91_TEMPLATE_ID,
    senderId: process.env.MSG91_SENDER_ID,
    otpExpiryMinutes: parseInt(process.env.MSG91_OTP_EXPIRY_MIN, 10) || 5,
    enabled: !!(process.env.MSG91_AUTH_KEY && process.env.MSG91_TEMPLATE_ID),
  },

  ai: {
    provider: process.env.AI_PROVIDER || 'anthropic',
    mockMode: process.env.MOCK_AI === 'true',
    lessonModel: process.env.AI_LESSON_MODEL,
    doubtModel: process.env.AI_DOUBT_MODEL,
    // Small deterministic sub-tasks — intent classification, quiz drafting, answer
    // grading. Short in, short out, and answerDoubt runs while the student waits,
    // so this wants the cheapest fast model. Falls back to AI_DOUBT_MODEL.
    cheapModel: process.env.AI_CHEAP_MODEL,
    // RAG answering + document extraction. Wants the opposite of cheapModel: a large
    // context window (a whole uploaded PDF has to fit) and good grounding. Falls back
    // to AI_LESSON_MODEL. Keep this separate from AI_CHEAP_MODEL — one value cannot
    // serve both without degrading one of them.
    knowledgeModel: process.env.AI_KNOWLEDGE_MODEL,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,

    // Lesson planning is the hardest reasoning task, so it runs with adaptive
    // thinking by default for deeper derivations/pedagogy (Opus 4.6+ / Sonnet 4.6+).
    // Set AI_LESSON_THINKING=off if the configured model does not support it — the
    // provider also auto-falls back on a 400, so a mismatch never loses a lesson.
    // 'adaptive' | 'off'.
    lessonThinking: (process.env.AI_LESSON_THINKING || 'adaptive').toLowerCase(),
    // Reasoning depth/effort for lesson planning. low | medium | high | xhigh | max.
    lessonEffort: (process.env.AI_LESSON_EFFORT || 'high').toLowerCase(),
  },

  // How much AI Teacher one student gets in a day. Separate from `ai` above
  // because that block is about WHICH model answers and this one is about HOW
  // MUCH anyone may ask — different question, different people changing it.
  aiUsage: {
    // The cap is money: what one student's Claude calls may cost per calendar month
    // (IST). This is only the fallback — Admin > Settings key 'ai_monthly_budget'
    // overrides it, and a per-student limit overrides both. 0 turns the cap off.
    monthlyLimitUsd: Math.max(0, parseFloat(process.env.AI_MONTHLY_LIMIT_USD || '2') || 0),
    // USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing
    // (checked 2026-12-25). Matched by model-id prefix. A model not listed is priced
    // at `default` (Sonnet 4.6 rates): over-charging a student a little is safer than
    // letting an unknown model run free. AI_PRICES_JSON can replace the table.
    prices: (() => {
      try { if (process.env.AI_PRICES_JSON) return JSON.parse(process.env.AI_PRICES_JSON) } catch (e) { console.warn('[env] AI_PRICES_JSON is not valid JSON, using built-in prices') }
      return {
        'claude-haiku-4-5': { in: 1, out: 5, cacheWrite: 1.25, cacheRead: 0.1 },
        'claude-sonnet-4-6': { in: 3, out: 15, cacheWrite: 3.75, cacheRead: 0.3 },
        'claude-sonnet-5': { in: 2, out: 10, cacheWrite: 2.5, cacheRead: 0.2 },
        default: { in: 3, out: 15, cacheWrite: 3.75, cacheRead: 0.3 },
      }
    })(),
    // The calendar day the cap resets on. The EC2 server runs in UTC, so leaving
    // this to the server's own clock would roll the day over at 5:30am IST and
    // hand a child a fresh 20 minutes in the middle of the night.
    timezone: (process.env.AI_USAGE_TZ || 'Asia/Kolkata').trim(),
    // A gap longer than this means the student went away, so it is not charged;
    // their next request opens a new burst instead. Shorter gaps are charged in
    // full, because the student was plainly working.
    idleSec: Math.max(10, parseInt(process.env.AI_USAGE_IDLE_SEC || '180', 10) || 180),
    // What one chat turn costs when nothing precedes it: roughly how long it
    // takes to read an answer. Without a floor, spacing questions out would be
    // free forever.
    minChargeSec: Math.max(1, parseInt(process.env.AI_USAGE_MIN_CHARGE_SEC || '20', 10) || 20),
    // Generating a lesson is several model calls and a deck of slides, so it
    // costs more than asking a question. Pricing them the same would understate
    // what a lesson actually consumes.
    lessonChargeSec: Math.max(1, parseInt(process.env.AI_USAGE_LESSON_CHARGE_SEC || '60', 10) || 60),
  },

  // Text-to-speech for the live teacher voice. One consistent, natural female
  // voice for every device/user. PRIMARY = ElevenLabs, and DELIBERATELY with no
  // fallback: the teacher has one voice, and a lesson that silently switches to a
  // different one mid-way is worse than a lesson that reports it cannot speak.
  //
  // ⚠ That choice means the key is load-bearing. No ELEVENLABS_API_KEY, or a spent
  // quota, and narration stops — the app drops to on-device TTS, which sounds like
  // a different teacher. OpenAI is still reachable by setting TTS_PROVIDER, it is
  // just no longer an automatic safety net.
  tts: {
    provider: process.env.TTS_PROVIDER || 'elevenlabs', // 'elevenlabs' | 'openai'

    // OpenAI — only used when TTS_PROVIDER=openai, and disabled without a key.
    // `instructions` only applies to the steerable gpt-4o-mini-tts model.
    apiKey: process.env.OPENAI_API_KEY,
    model: process.env.TTS_MODEL || 'gpt-4o-mini-tts',
    voice: process.env.TTS_VOICE || 'coral',
    format: process.env.TTS_FORMAT || 'mp3',
    instructions: process.env.TTS_INSTRUCTIONS
      || 'You are a warm, calm and confident female school teacher speaking to one student. Speak clearly at a relaxed classroom pace, with natural pauses at full stops. Sound encouraging and patient — never rushed, dramatic or robotic.',
    maxChars: parseInt(process.env.TTS_MAX_CHARS, 10) || 1200,
    // Reported to the admin console. On ElevenLabs there is no fallback, so this
    // is only true with a key — the console must not claim a voice that cannot speak.
    enabled: (process.env.TTS_PROVIDER || 'elevenlabs') === 'elevenlabs'
      ? !!process.env.ELEVENLABS_API_KEY
      : true,

    // ── ElevenLabs — the teacher's voice ──────────────────────────────────────
    // PAID: a free ElevenLabs plan cannot use the TTS API at all (it answers 402
    // paid_plan_required), so the key must belong to a paying account.
    //
    // ⚠ The voice id below is a VOICE LIBRARY voice. A library voice has to be
    // added to the account ("Add to my voices") before the API will accept its id;
    // until then every request comes back as a 404 for that voice.
    elevenApiKey: process.env.ELEVENLABS_API_KEY,
    elevenVoiceId: process.env.ELEVENLABS_VOICE_ID || 'Ghr5KCyOzBvJpcdBbJhE',
    elevenModel: process.env.ELEVENLABS_MODEL || 'eleven_flash_v2_5', // cheap + low-latency
  },

  // HeyGen real-time streaming avatar (WebRTC/LiveKit) for the live teacher video.
  // Real per-minute cost (~$0.20/min), so this is OFF by default and gated per-request
  // to req.scope.tester (TESTER_EMAILS) on top of `enabled` — see routes/avatar.js.
  // Still being iterated on (see docs/plan) — not wired into the client yet.
  avatar: {
    heygenApiKey: process.env.HEYGEN_API_KEY,
    heygenAvatarId: process.env.HEYGEN_AVATAR_ID,
    sessionDurationSec: parseInt(process.env.HEYGEN_SESSION_DURATION_SEC, 10) || 600,
    idleTimeoutSec: parseInt(process.env.HEYGEN_IDLE_TIMEOUT_SEC, 10) || 300,
    quality: process.env.HEYGEN_QUALITY || 'medium',
    enabled: process.env.HEYGEN_ENABLED === 'true',
    maxConcurrentSessions: parseInt(process.env.HEYGEN_MAX_CONCURRENT, 10) || 4,
  },

  // Knowledge (RAG) layer. Validated lazily at call time so the server starts
  // without embedding credentials configured.
  embeddings: {
    provider: process.env.EMBEDDING_PROVIDER || 'voyage',
    model: process.env.EMBEDDING_MODEL || 'voyage-3.5-lite',
    dimension: parseInt(process.env.EMBEDDING_DIM, 10) || 1024,
    voyageApiKey: process.env.VOYAGE_API_KEY,
    openaiApiKey: process.env.OPENAI_API_KEY,
  },

  rag: {
    topK: parseInt(process.env.RAG_TOP_K, 10) || 5,
    // 0.2 was far too permissive — near-irrelevant chunks (~0.2 cosine) passed the
    // gate and became "context", so the model answered from noise (hallucination).
    // Real matches sit ~0.6-0.73, so 0.35 admits genuine hits and rejects noise.
    minSimilarity: process.env.RAG_MIN_SIMILARITY ? parseFloat(process.env.RAG_MIN_SIMILARITY) : 0.35,
    chunkSize: parseInt(process.env.RAG_CHUNK_SIZE, 10) || 1500,
    chunkOverlap: parseInt(process.env.RAG_CHUNK_OVERLAP, 10) || 200,
    maxUploadBytes: parseInt(process.env.KNOWLEDGE_MAX_UPLOAD_BYTES, 10) || 5000000,
  },

  // CORS. A wildcard origin is INVALID together with credentials: true — browsers
  // reject `Access-Control-Allow-Origin: *` on any credentialed request, which silently
  // broke the admin portal, and leaving it wildcard in production is also wide open.
  // So: explicit list when ALLOWED_ORIGINS is set; in dev, reflect any origin (valid
  // with credentials, since the header echoes the caller); in production, no origin is
  // allowed unless configured — validateEnv() below refuses to start without it.
  cors: {
    origins: process.env.ALLOWED_ORIGINS
      ? process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
      : (process.env.NODE_ENV !== 'production' ? true : []),
  },

  // Feature flags. Default OFF — with every flag OFF the app behaves exactly as
  // it does today. Flip only after the matching rollout step (e.g. persistChecks
  // needs the nullable Slide.check/reteach columns applied via `prisma db push`).
  flags: {
    persistChecks: process.env.PERSIST_CHECKS === 'true',
    // Gates the in-lesson check → durable mastery loop (server resolves the concept and
    // folds the outcome into student_concepts). OFF = the /check endpoint accepts but
    // never writes mastery (recorded:false) — exactly today's behaviour.
    diagnosticGate: process.env.DIAGNOSTIC_GATE === 'true',
  },
}

module.exports = { validateEnv, config }
