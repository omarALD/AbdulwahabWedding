require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const QRCode = require('qrcode');

const app = express();
const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI;
const TOTAL_BUDGET = Math.max(1, parseInt(process.env.TOTAL_BUDGET || '500', 10) || 500);
const ADMIN_PIN = String(process.env.ADMIN_PIN || '2027').trim();

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Guest / QR Invite Schema & Model (collection: guests)
const guestSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    name: {
      type: String,
      default: '',
      trim: true,
      maxlength: 120,
    },
    maxGuests: {
      type: Number,
      required: true,
      min: 1,
      default: 1,
    },
    checkedInCount: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    // Legacy compatibility fields
    checkedIn: {
      type: Boolean,
      default: false,
    },
    checkedInAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ['active', 'revoked'],
      default: 'active',
      index: true,
    },
    sent: {
      type: Boolean,
      default: false,
    },
    sentAt: {
      type: Date,
      default: null,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    refundedSeats: {
      type: Number,
      default: 0,
      min: 0,
    },
    checkInHistory: [
      {
        count: { type: Number, required: true, min: 1 },
        at: { type: Date, default: Date.now },
        _id: false,
      },
    ],
  },
  {
    collection: 'guests',
    versionKey: false,
    timestamps: true,
  }
);

guestSchema.index({ status: 1, createdAt: -1 });

const Guest = mongoose.model('Guest', guestSchema);

// Unified Seat Budget Schema & Model (collection: budgets)
const budgetSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      required: true,
    },
    totalBudget: {
      type: Number,
      required: true,
      default: TOTAL_BUDGET,
      min: 1,
    },
    issuedSeats: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'budgets',
    versionKey: false,
  }
);

const Budget = mongoose.model('Budget', budgetSchema);

// RSVP Schema & Model (collection: rsvps)
const rsvpSchema = new mongoose.Schema(
  {
    deviceId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 128,
    },
    confirmed: {
      type: Boolean,
      required: true,
    },
    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'rsvps',
    versionKey: false,
  }
);

const Rsvp = mongoose.model('Rsvp', rsvpSchema);

// Women's RSVP Schema & Model (separate collection: rsvps_women)
const womenRsvpSchema = new mongoose.Schema(
  {
    deviceId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 128,
    },
    confirmed: {
      type: Boolean,
      required: true,
    },
    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'rsvps_women',
    versionKey: false,
  }
);

const WomenRsvp = mongoose.model('WomenRsvp', womenRsvpSchema);

// Bride's Family Women's RSVP Schema & Model (separate collection: rsvps_women_bride)
const womenBrideRsvpSchema = new mongoose.Schema(
  {
    deviceId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 128,
    },
    confirmed: {
      type: Boolean,
      required: true,
    },
    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'rsvps_women_bride',
    versionKey: false,
  }
);

const WomenBrideRsvp = mongoose.model('WomenBrideRsvp', womenBrideRsvpSchema);

// Helpers
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

function generateInviteCode() {
  const digits = crypto.randomInt(1000, 10000);
  const letter = CODE_LETTERS[crypto.randomInt(0, CODE_LETTERS.length)];
  return `W-${digits}${letter}`;
}

function formatInvite(doc) {
  const maxGuests = Number(doc.maxGuests || 1);
  const checkedInCount = Number(doc.checkedInCount || 0);
  return {
    code: doc.code,
    name: doc.name || '',
    maxGuests,
    checkedInCount,
    remaining: Math.max(0, maxGuests - checkedInCount),
    status: doc.status || 'active',
    sent: Boolean(doc.sent),
    sentAt: doc.sentAt || null,
    revokedAt: doc.revokedAt || null,
    refundedSeats: Number(doc.refundedSeats || 0),
    checkedInAt: doc.checkedInAt || null,
    checkInHistory: Array.isArray(doc.checkInHistory) ? doc.checkInHistory : [],
    createdAt: doc.createdAt || null,
  };
}

// Normalize legacy guests and synchronize main_budget on startup
async function syncBudgetAndLegacyGuests() {
  // Backfill legacy guests created before the countdown/budget upgrade
  await Guest.updateMany(
    { status: { $exists: false } },
    { $set: { status: 'active' } }
  );
  await Guest.updateMany(
    { maxGuests: { $exists: false } },
    { $set: { maxGuests: 1 } }
  );
  await Guest.updateMany(
    { checkedInCount: { $exists: false }, checkedIn: true },
    { $set: { checkedInCount: 1 } }
  );
  await Guest.updateMany(
    { checkedInCount: { $exists: false }, checkedIn: { $ne: true } },
    { $set: { checkedInCount: 0 } }
  );

  // Recompute exact committed seats:
  // Active cards consume their full maxGuests; revoked cards still consume anyone who already entered.
  const agg = await Guest.aggregate([
    {
      $group: {
        _id: '$status',
        maxSum: { $sum: { $ifNull: ['$maxGuests', 1] } },
        checkedInSum: { $sum: { $ifNull: ['$checkedInCount', 0] } },
      },
    },
  ]);

  let committedSeats = 0;
  for (const row of agg) {
    if (row._id === 'revoked') {
      committedSeats += row.checkedInSum || 0;
    } else {
      committedSeats += row.maxSum || 0;
    }
  }

  await Budget.findOneAndUpdate(
    { _id: 'main_budget' },
    {
      $set: {
        totalBudget: TOTAL_BUDGET,
        issuedSeats: committedSeats,
        updatedAt: new Date(),
      },
    },
    { upsert: true, new: true }
  );
}

async function getAdminSummary() {
  const [budgetDoc, agg, rsvpCount, womenRsvpCount, womenBrideRsvpCount] = await Promise.all([
    Budget.findById('main_budget').lean(),
    Guest.aggregate([
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          maxSum: { $sum: { $ifNull: ['$maxGuests', 1] } },
          checkedInSum: { $sum: { $ifNull: ['$checkedInCount', 0] } },
        },
      },
    ]),
    Rsvp.countDocuments({ confirmed: true }),
    WomenRsvp.countDocuments({ confirmed: true }),
    WomenBrideRsvp.countDocuments({ confirmed: true }),
  ]);

  let activeCount = 0;
  let revokedCount = 0;
  let activeSeats = 0;
  let totalCheckedIn = 0;

  for (const row of agg) {
    totalCheckedIn += row.checkedInSum || 0;
    if (row._id === 'revoked') {
      revokedCount += row.count || 0;
    } else {
      activeCount += row.count || 0;
      activeSeats += row.maxSum || 0;
    }
  }

  const totalBudget = budgetDoc ? budgetDoc.totalBudget : TOTAL_BUDGET;
  const issuedSeats = budgetDoc ? budgetDoc.issuedSeats : activeSeats;
  const availableSeats = Math.max(0, totalBudget - issuedSeats);

  return {
    totalBudget,
    issuedSeats,
    activeSeats,
    availableSeats,
    totalCheckedIn,
    activeCount,
    revokedCount,
    rsvpCount,
    womenRsvpCount,
    womenBrideRsvpCount,
    womenRsvpTotal: womenRsvpCount + womenBrideRsvpCount,
  };
}

// Admin PIN middleware
function requireAdminPin(req, res, next) {
  const provided = String(req.headers['x-admin-pin'] || req.query.pin || '').trim();
  if (!provided || provided !== ADMIN_PIN) {
    return res.status(401).json({ message: 'رمز الإدارة غير صحيح' });
  }
  return next();
}

// Health check endpoint (for UptimeRobot / cron-job.org on Render)
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// ========================
// Admin API Endpoints
// ========================

app.post('/api/admin/verify', requireAdminPin, (req, res) => {
  res.json({ ok: true });
});

app.get('/api/admin/summary', requireAdminPin, async (req, res) => {
  try {
    const summary = await getAdminSummary();
    return res.json(summary);
  } catch (err) {
    console.error('Error in GET /api/admin/summary:', err);
    return res.status(500).json({ message: 'تعذر جلب ملخص المقاعد' });
  }
});

app.get('/api/admin/invites', requireAdminPin, async (req, res) => {
  try {
    const status = String(req.query.status || 'all').trim();
    const maxGuestsParam = req.query.maxGuests ? parseInt(req.query.maxGuests, 10) : null;
    const search = String(req.query.search || '').trim();
    const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));

    const filter = {};
    if (status === 'active' || status === 'revoked') {
      filter.status = status;
    }
    if (maxGuestsParam && Number.isInteger(maxGuestsParam) && maxGuestsParam > 0) {
      filter.maxGuests = maxGuestsParam;
    }
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(escaped, 'i');
      filter.$or = [{ code: rx }, { name: rx }];
    }

    const [docs, totalItems, summary] = await Promise.all([
      Guest.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Guest.countDocuments(filter),
      getAdminSummary(),
    ]);

    return res.json({
      invites: docs.map(formatInvite),
      pagination: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
      summary,
    });
  } catch (err) {
    console.error('Error in GET /api/admin/invites:', err);
    return res.status(500).json({ message: 'تعذر جلب قائمة البطاقات' });
  }
});

app.post('/api/admin/invites', requireAdminPin, async (req, res) => {
  let reservedSeats = 0;
  try {
    const maxGuests = parseInt(req.body && req.body.maxGuests, 10);
    const rawName = req.body && typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const name = rawName.slice(0, 120);

    if (!Number.isInteger(maxGuests) || maxGuests < 1 || maxGuests > 10) {
      return res.status(400).json({ message: 'وزن البطاقة يجب أن يكون رقماً صحيحاً بين 1 و 10' });
    }

    // Atomically reserve seats from the unified 500 budget
    const reservedBudget = await Budget.findOneAndUpdate(
      {
        _id: 'main_budget',
        $expr: { $lte: [{ $add: ['$issuedSeats', maxGuests] }, '$totalBudget'] },
      },
      {
        $inc: { issuedSeats: maxGuests },
        $set: { updatedAt: new Date() },
      },
      { new: true }
    );

    if (!reservedBudget) {
      const summary = await getAdminSummary();
      return res.status(409).json({
        message: 'الرصيد المتاح لا يكفي لتوليد هذه البطاقة',
        summary,
      });
    }

    reservedSeats = maxGuests;

    // Generate unique code with retry on duplicate key (E11000)
    let createdDoc = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const code = generateInviteCode();
        createdDoc = await Guest.create({
          code,
          name,
          maxGuests,
          checkedInCount: 0,
          checkedIn: false,
          checkedInAt: null,
          status: 'active',
          sent: false,
          sentAt: null,
          revokedAt: null,
          refundedSeats: 0,
          checkInHistory: [],
        });
        break;
      } catch (err) {
        lastErr = err;
        if (err && err.code === 11000) continue;
        throw err;
      }
    }

    if (!createdDoc) {
      throw lastErr || new Error('Failed to generate unique invite code');
    }

    reservedSeats = 0; // Reservation successfully committed to Guest
    const summary = await getAdminSummary();

    return res.status(201).json({
      message: 'تم توليد البطاقة بنجاح',
      invite: formatInvite(createdDoc),
      summary,
    });
  } catch (err) {
    if (reservedSeats > 0) {
      await Budget.updateOne(
        { _id: 'main_budget' },
        { $inc: { issuedSeats: -reservedSeats }, $set: { updatedAt: new Date() } }
      ).catch(() => {});
    }
    console.error('Error in POST /api/admin/invites:', err);
    return res.status(500).json({ message: 'حدث خطأ أثناء توليد البطاقة' });
  }
});

app.post('/api/admin/invites/:code/revoke', requireAdminPin, async (req, res) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    const confirm = Boolean(req.body && req.body.confirm === true);

    if (!code) {
      return res.status(400).json({ message: 'كود البطاقة غير صالح' });
    }

    const existing = await Guest.findOne({ code }).lean();
    if (!existing) {
      return res.status(404).json({ message: 'البطاقة غير موجودة' });
    }

    if (existing.status === 'revoked') {
      const summary = await getAdminSummary();
      return res.status(409).json({
        message: 'البطاقة ملغاة مسبقاً',
        alreadyRevoked: true,
        summary,
      });
    }

    const maxGuests = Number(existing.maxGuests || 1);
    const checkedInCount = Number(existing.checkedInCount || 0);
    const remaining = Math.max(0, maxGuests - checkedInCount);

    // Server-side confirmation guard if someone already entered or the card was marked sent
    if ((checkedInCount > 0 || existing.sent) && !confirm) {
      return res.status(409).json({
        requiresConfirmation: true,
        checkedInCount,
        sent: Boolean(existing.sent),
        maxGuests,
        remaining,
        message:
          checkedInCount > 0
            ? `دخل من هذه البطاقة (${checkedInCount}) من أصل (${maxGuests}) بالفعل. سيتم إلغاء البطاقة وإرجاع المتبقي فقط (${remaining}) للرصيد المتاح.`
            : 'هذه البطاقة محدّدة كمُرسلة مسبقاً. هل أنت متأكد من إلغائها وإرجاع مقاعدها للرصيد المتاح؟',
      });
    }

    // Atomic revoke matching current status and checkedInCount to prevent double-refund or race with gate scan
    const revoked = await Guest.findOneAndUpdate(
      { code, status: 'active', checkedInCount },
      {
        $set: {
          status: 'revoked',
          revokedAt: new Date(),
          refundedSeats: remaining,
        },
      },
      { new: true }
    );

    if (!revoked) {
      return res.status(409).json({
        message: 'تغيّرت حالة البطاقة للتو، يُرجى التحديث وإعادة المحاولة',
      });
    }

    if (remaining > 0) {
      await Budget.updateOne(
        { _id: 'main_budget' },
        { $inc: { issuedSeats: -remaining }, $set: { updatedAt: new Date() } }
      );
    }

    const summary = await getAdminSummary();
    return res.json({
      message:
        remaining > 0
          ? `تم إلغاء البطاقة وإرجاع (${remaining}) مقعد للرصيد المتاح`
          : 'تم إلغاء البطاقة (جميع المقاعد كانت مستخدمة)',
      invite: formatInvite(revoked),
      summary,
    });
  } catch (err) {
    console.error('Error in POST /api/admin/invites/:code/revoke:', err);
    return res.status(500).json({ message: 'تعذر إلغاء البطاقة' });
  }
});

app.patch('/api/admin/invites/:code/sent', requireAdminPin, async (req, res) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    const sent = req.body && typeof req.body.sent === 'boolean' ? req.body.sent : true;

    const updated = await Guest.findOneAndUpdate(
      { code },
      { $set: { sent, sentAt: sent ? new Date() : null } },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({ message: 'البطاقة غير موجودة' });
    }

    return res.json({
      message: sent ? 'تم تعليم البطاقة كمُرسلة' : 'تم إلغاء علامة الإرسال',
      invite: formatInvite(updated),
    });
  } catch (err) {
    console.error('Error in PATCH /api/admin/invites/:code/sent:', err);
    return res.status(500).json({ message: 'تعذر تحديث حالة الإرسال' });
  }
});

app.get('/api/admin/invites/:code/qr', requireAdminPin, async (req, res) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    const existing = await Guest.findOne({ code }, { code: 1 }).lean();
    if (!existing) {
      return res.status(404).json({ message: 'البطاقة غير موجودة' });
    }

    const pngBuffer = await QRCode.toBuffer(existing.code, {
      type: 'png',
      width: 768,
      margin: 2,
      color: {
        dark: '#111827',
        light: '#FFFFFF',
      },
    });

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    if (req.query.download === '1') {
      const safeName = existing.code.replace(/[^A-Z0-9_-]/gi, '_');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}.png"`);
    }
    return res.send(pngBuffer);
  } catch (err) {
    console.error('Error in GET /api/admin/invites/:code/qr:', err);
    return res.status(500).json({ message: 'تعذر توليد صورة الباركود' });
  }
});

app.post('/api/admin/invites/:code/restore', requireAdminPin, async (req, res) => {
  let reservedSeats = 0;
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    const existing = await Guest.findOne({ code }).lean();
    if (!existing) {
      return res.status(404).json({ message: 'البطاقة غير موجودة' });
    }
    if (existing.status !== 'revoked') {
      const summary = await getAdminSummary();
      return res.status(409).json({ message: 'البطاقة فعالة بالفعل', summary });
    }

    const seatsToReserve = Math.max(0, Number(existing.refundedSeats || 0));
    if (seatsToReserve > 0) {
      const reservedBudget = await Budget.findOneAndUpdate(
        {
          _id: 'main_budget',
          $expr: { $lte: [{ $add: ['$issuedSeats', seatsToReserve] }, '$totalBudget'] },
        },
        {
          $inc: { issuedSeats: seatsToReserve },
          $set: { updatedAt: new Date() },
        },
        { new: true }
      );
      if (!reservedBudget) {
        const summary = await getAdminSummary();
        return res.status(409).json({
          message: `الرصيد المتاح لا يكفي لاستعادة البطاقة (تحتاج ${seatsToReserve} مقعد)`,
          summary,
        });
      }
      reservedSeats = seatsToReserve;
    }

    const restored = await Guest.findOneAndUpdate(
      { code, status: 'revoked' },
      {
        $set: {
          status: 'active',
          revokedAt: null,
          refundedSeats: 0,
        },
      },
      { new: true }
    );

    if (!restored) {
      if (reservedSeats > 0) {
        await Budget.updateOne(
          { _id: 'main_budget' },
          { $inc: { issuedSeats: -reservedSeats }, $set: { updatedAt: new Date() } }
        ).catch(() => {});
      }
      return res.status(409).json({ message: 'تغيّرت حالة البطاقة، يُرجى التحديث' });
    }

    reservedSeats = 0;
    const summary = await getAdminSummary();
    return res.json({
      message: 'تمت استعادة البطاقة بنجاح',
      invite: formatInvite(restored),
      summary,
    });
  } catch (err) {
    if (reservedSeats > 0) {
      await Budget.updateOne(
        { _id: 'main_budget' },
        { $inc: { issuedSeats: -reservedSeats }, $set: { updatedAt: new Date() } }
      ).catch(() => {});
    }
    console.error('Error in POST /api/admin/invites/:code/restore:', err);
    return res.status(500).json({ message: 'تعذر استعادة البطاقة' });
  }
});

app.post('/api/admin/invites/:code/reset-checkin', requireAdminPin, async (req, res) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    const mode = req.body && req.body.mode === 'one' ? 'one' : 'all';

    const existing = await Guest.findOne({ code });
    if (!existing) {
      return res.status(404).json({ message: 'البطاقة غير موجودة' });
    }
    if (existing.status === 'revoked') {
      return res.status(409).json({ message: 'لا يمكن تعديل الدخول لبطاقة ملغاة' });
    }

    const currentCount = Number(existing.checkedInCount || 0);
    if (currentCount <= 0) {
      const summary = await getAdminSummary();
      return res.status(409).json({ message: 'لا يوجد دخول مسجل على هذه البطاقة', summary });
    }

    if (mode === 'one') {
      const nextCount = Math.max(0, currentCount - 1);
      const history = Array.isArray(existing.checkInHistory) ? existing.checkInHistory.slice() : [];
      if (history.length > 0) {
        const last = history[history.length - 1];
        if (last.count > 1) last.count -= 1;
        else history.pop();
      }
      existing.checkedInCount = nextCount;
      existing.checkedIn = nextCount > 0;
      existing.checkedInAt = nextCount > 0 && history.length > 0 ? history[history.length - 1].at : null;
      existing.checkInHistory = history;
    } else {
      existing.checkedInCount = 0;
      existing.checkedIn = false;
      existing.checkedInAt = null;
      existing.checkInHistory = [];
    }

    await existing.save();
    const summary = await getAdminSummary();
    return res.json({
      message: mode === 'one' ? 'تم التراجع عن دخول شخص واحد' : 'تم تصفير تسجيل الدخول للبطاقة بالكامل',
      invite: formatInvite(existing),
      summary,
    });
  } catch (err) {
    console.error('Error in POST /api/admin/invites/:code/reset-checkin:', err);
    return res.status(500).json({ message: 'تعذر التراجع عن تسجيل الدخول' });
  }
});

// ========================
// Gate Scanner Endpoints
// ========================

// Check-in endpoint with atomic countdown (supports partial family entry)
app.post('/api/checkin', async (req, res) => {
  try {
    const rawCode = req.body && req.body.code;
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    const rawCount = req.body && req.body.count !== undefined ? req.body.count : 1;
    const count = parseInt(rawCount, 10);

    if (!code) {
      return res.status(400).json({ reason: 'invalid_code', message: 'يرجى إرسال كود البطاقة' });
    }
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      return res.status(400).json({ reason: 'invalid_count', message: 'عدد الداخلين غير صالح' });
    }

    const now = new Date();

    // Atomic update: only succeeds if card is active and checkedInCount + count <= maxGuests
    const updatedGuest = await Guest.findOneAndUpdate(
      {
        code,
        status: 'active',
        $expr: { $lte: [{ $add: ['$checkedInCount', count] }, '$maxGuests'] },
      },
      {
        $inc: { checkedInCount: count },
        $set: { checkedIn: true, checkedInAt: now },
        $push: { checkInHistory: { count, at: now } },
      },
      { new: true }
    );

    if (updatedGuest) {
      const remaining = Math.max(0, updatedGuest.maxGuests - updatedGuest.checkedInCount);
      return res.status(200).json({
        message: remaining > 0 ? `تم تسجيل دخول +${count}` : 'تم تسجيل الدخول واكتمل العدد',
        name: updatedGuest.name || '',
        code: updatedGuest.code,
        added: count,
        checkedInCount: updatedGuest.checkedInCount,
        maxGuests: updatedGuest.maxGuests,
        remaining,
        checkedInAt: updatedGuest.checkedInAt,
      });
    }

    // Not updated: inspect exact reason
    const existingGuest = await Guest.findOne({ code }).lean();
    if (!existingGuest) {
      return res.status(404).json({ reason: 'not_found', message: 'كود غير صحيح' });
    }

    if (existingGuest.status === 'revoked') {
      return res.status(403).json({
        reason: 'revoked',
        message: 'الباركود ملغي',
        name: existingGuest.name || '',
        code: existingGuest.code,
        revokedAt: existingGuest.revokedAt || null,
      });
    }

    const maxGuests = Number(existingGuest.maxGuests || 1);
    const checkedInCount = Number(existingGuest.checkedInCount || 0);
    const remaining = Math.max(0, maxGuests - checkedInCount);

    if (remaining <= 0) {
      return res.status(409).json({
        reason: 'exhausted',
        message: `اكتمل العدد (${maxGuests} من ${maxGuests})`,
        name: existingGuest.name || '',
        code: existingGuest.code,
        checkedInCount,
        maxGuests,
        remaining: 0,
        checkedInAt: existingGuest.checkedInAt || null,
      });
    }

    return res.status(409).json({
      reason: 'exceeds_remaining',
      message: `المتبقي ${remaining} فقط من أصل ${maxGuests}`,
      name: existingGuest.name || '',
      code: existingGuest.code,
      checkedInCount,
      maxGuests,
      remaining,
    });
  } catch (err) {
    console.error('Error in /api/checkin:', err);
    return res.status(500).json({ message: 'حدث خطأ في الخادم، حاول مرة أخرى' });
  }
});

// Undo check-in endpoint for Gate Scanner (protects against accidental/test scans)
app.post('/api/checkin/undo', async (req, res) => {
  try {
    const rawCode = req.body && req.body.code;
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    const requestedCount = req.body && req.body.count !== undefined ? parseInt(req.body.count, 10) : null;

    if (!code) {
      return res.status(400).json({ message: 'يرجى إرسال كود البطاقة' });
    }

    const guest = await Guest.findOne({ code });
    if (!guest) {
      return res.status(404).json({ message: 'البطاقة غير موجودة' });
    }
    if (guest.status === 'revoked') {
      return res.status(403).json({ message: 'البطاقة ملغاة' });
    }

    const currentCount = Number(guest.checkedInCount || 0);
    if (currentCount <= 0) {
      return res.status(409).json({ message: 'لا يوجد دخول مسجل للتراجع عنه' });
    }

    const history = Array.isArray(guest.checkInHistory) ? guest.checkInHistory.slice() : [];
    const lastEntryCount = history.length > 0 ? Number(history[history.length - 1].count || 1) : 1;
    const undoCount = Math.min(
      currentCount,
      Math.max(1, Number.isInteger(requestedCount) && requestedCount > 0 ? requestedCount : lastEntryCount)
    );

    let toRemove = undoCount;
    while (toRemove > 0 && history.length > 0) {
      const last = history[history.length - 1];
      if (last.count <= toRemove) {
        toRemove -= last.count;
        history.pop();
      } else {
        last.count -= toRemove;
        toRemove = 0;
      }
    }

    const nextCount = Math.max(0, currentCount - undoCount);
    guest.checkedInCount = nextCount;
    guest.checkedIn = nextCount > 0;
    guest.checkedInAt = nextCount > 0 && history.length > 0 ? history[history.length - 1].at : null;
    guest.checkInHistory = history;
    await guest.save();

    const maxGuests = Number(guest.maxGuests || 1);
    const remaining = Math.max(0, maxGuests - nextCount);

    return res.status(200).json({
      message: `تم التراجع عن تسجيل دخول (${undoCount})`,
      code: guest.code,
      name: guest.name || '',
      undone: undoCount,
      checkedInCount: nextCount,
      maxGuests,
      remaining,
    });
  } catch (err) {
    console.error('Error in /api/checkin/undo:', err);
    return res.status(500).json({ message: 'حدث خطأ في الخادم أثناء التراجع' });
  }
});

// ========================
// RSVP Endpoints
// ========================

// RSVP endpoint (one-click confirm/undo per deviceId via upsert)
app.post('/api/rsvp', async (req, res) => {
  try {
    const rawDeviceId = req.body && req.body.deviceId;
    const confirmed = req.body && req.body.confirmed;
    const deviceId = typeof rawDeviceId === 'string' ? rawDeviceId.trim() : '';

    if (!deviceId || deviceId.length > 128) {
      return res.status(400).json({ message: 'معرّف الجهاز غير صالح' });
    }
    if (typeof confirmed !== 'boolean') {
      return res.status(400).json({ message: 'قيمة confirmed يجب أن تكون true أو false' });
    }

    const rsvp = await Rsvp.findOneAndUpdate(
      { deviceId },
      { $set: { confirmed, updatedAt: new Date() } },
      { upsert: true, new: true }
    );

    return res.status(200).json({
      message: confirmed ? 'تم تأكيد الحضور بنجاح' : 'تم التراجع عن تأكيد الحضور',
      deviceId: rsvp.deviceId,
      confirmed: rsvp.confirmed,
      updatedAt: rsvp.updatedAt,
    });
  } catch (err) {
    console.error('Error in /api/rsvp:', err);
    return res.status(500).json({ message: 'حدث خطأ في الخادم، حاول مرة أخرى' });
  }
});

// Women's RSVP endpoint (separate counter per deviceId via upsert)
app.post('/api/rsvp/women', async (req, res) => {
  try {
    const rawDeviceId = req.body && req.body.deviceId;
    const confirmed = req.body && req.body.confirmed;
    const deviceId = typeof rawDeviceId === 'string' ? rawDeviceId.trim() : '';

    if (!deviceId || deviceId.length > 128) {
      return res.status(400).json({ message: 'معرّف الجهاز غير صالح' });
    }
    if (typeof confirmed !== 'boolean') {
      return res.status(400).json({ message: 'قيمة confirmed يجب أن تكون true أو false' });
    }

    const rsvp = await WomenRsvp.findOneAndUpdate(
      { deviceId },
      { $set: { confirmed, updatedAt: new Date() } },
      { upsert: true, new: true }
    );

    return res.status(200).json({
      message: confirmed ? 'تم تأكيد حضوركنّ بنجاح' : 'تم التراجع عن تأكيد الحضور',
      deviceId: rsvp.deviceId,
      confirmed: rsvp.confirmed,
      updatedAt: rsvp.updatedAt,
    });
  } catch (err) {
    console.error('Error in /api/rsvp/women:', err);
    return res.status(500).json({ message: 'حدث خطأ في الخادم، حاول مرة أخرى' });
  }
});

// Bride's Family Women's RSVP endpoint (separate counter per deviceId via upsert)
app.post('/api/rsvp/women-bride', async (req, res) => {
  try {
    const rawDeviceId = req.body && req.body.deviceId;
    const confirmed = req.body && req.body.confirmed;
    const deviceId = typeof rawDeviceId === 'string' ? rawDeviceId.trim() : '';

    if (!deviceId || deviceId.length > 128) {
      return res.status(400).json({ message: 'معرّف الجهاز غير صالح' });
    }
    if (typeof confirmed !== 'boolean') {
      return res.status(400).json({ message: 'قيمة confirmed يجب أن تكون true أو false' });
    }

    const rsvp = await WomenBrideRsvp.findOneAndUpdate(
      { deviceId },
      { $set: { confirmed, updatedAt: new Date() } },
      { upsert: true, new: true }
    );

    return res.status(200).json({
      message: confirmed ? 'تم تأكيد حضوركنّ بنجاح' : 'تم التراجع عن تأكيد الحضور',
      deviceId: rsvp.deviceId,
      confirmed: rsvp.confirmed,
      updatedAt: rsvp.updatedAt,
    });
  } catch (err) {
    console.error('Error in /api/rsvp/women-bride:', err);
    return res.status(500).json({ message: 'حدث خطأ في الخادم، حاول مرة أخرى' });
  }
});

// Attendance stats endpoint
app.get('/api/stats', async (req, res) => {
  try {
    const summary = await getAdminSummary();

    return res.json({
      checkedIn: summary.totalCheckedIn,
      total: summary.issuedSeats,
      totalCheckedIn: summary.totalCheckedIn,
      issuedSeats: summary.issuedSeats,
      totalBudget: summary.totalBudget,
      availableSeats: summary.availableSeats,
      activeCards: summary.activeCount,
      revokedCards: summary.revokedCount,
      rsvpCount: summary.rsvpCount,
      womenRsvpCount: summary.womenRsvpCount,
      womenBrideRsvpCount: summary.womenBrideRsvpCount,
      womenRsvpTotal: summary.womenRsvpTotal,
    });
  } catch (err) {
    console.error('Error in /api/stats:', err);
    return res.status(500).json({ message: 'تعذر جلب الإحصائيات' });
  }
});

// Start server after connecting to MongoDB
async function startServer() {
  if (!MONGO_URI) {
    console.error('MONGO_URI is missing in .env');
    process.exit(1);
  }

  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to MongoDB Atlas (wedding_qr)');

    await syncBudgetAndLegacyGuests();
    console.log(`Seat budget synchronized (totalBudget=${TOTAL_BUDGET})`);

    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
      console.log(`Scanner UI: http://localhost:${PORT}/scanner.html`);
      console.log(`Admin UI:   http://localhost:${PORT}/admin.html`);
    });
  } catch (err) {
    console.error('Failed to connect to MongoDB:', err.message);
    process.exit(1);
  }
}

startServer();
