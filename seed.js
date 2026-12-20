require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const QRCode = require('qrcode');

const MONGO_URI = process.env.MONGO_URI;
const GUESTS_FILE = path.join(__dirname, 'guests.json');
const QR_OUTPUT_DIR = path.join(__dirname, 'qr_codes');

const guestSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    checkedIn: {
      type: Boolean,
      default: false,
    },
    checkedInAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'guests',
    versionKey: false,
  }
);

const Guest = mongoose.model('Guest', guestSchema);

const SAMPLE_NAMES = [
  'أحمد محمد العلي',
  'خالد عبدالله السعد',
  'فهد ناصر القحطاني',
  'سعد إبراهيم الحربي',
  'عبدالرحمن يوسف الشمري',
  'عمر طارق الزهراني',
  'فيصل سلطان العتيبي',
  'بندر حمد الدوسري',
  'سلمان راشد الغامدي',
  'ماجد صالح الشهري',
  'تركي عبدالعزيز المطيري',
  'وليد حسن البقمي',
  'نايف فؤاد الجهني',
  'مشعل عادل العنزي',
  'ياسر جمال الخالدي',
  'زياد منصور السبيعي',
  'مهند كريم الرشيدي',
  'رامي سامي العمري',
  'هشام وليد الحارثي',
  'طلال بدر المري',
];

function generateUniqueCode(existingCodes) {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code;
  do {
    const digits = crypto.randomInt(1000, 10000);
    const letter = letters[crypto.randomInt(0, letters.length)];
    code = `W-${digits}${letter}`;
  } while (existingCodes.has(code));
  existingCodes.add(code);
  return code;
}

function loadGuestsList() {
  if (fs.existsSync(GUESTS_FILE)) {
    const raw = fs.readFileSync(GUESTS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      console.log(`Loaded ${parsed.length} guests from guests.json`);
      return parsed.map((entry) =>
        typeof entry === 'string' ? { name: entry.trim() } : entry
      );
    }
  }

  // Optional CLI flag: node seed.js --count=600
  const countArg = process.argv.find((arg) => arg.startsWith('--count='));
  const count = countArg ? Math.max(1, parseInt(countArg.split('=')[1], 10) || 20) : SAMPLE_NAMES.length;

  console.log(`No guests.json found; generating ${count} sample guests.`);
  return Array.from({ length: count }, (_, i) => ({
    name: i < SAMPLE_NAMES.length ? SAMPLE_NAMES[i] : `مدعو رقم ${i + 1}`,
  }));
}

async function seed() {
  if (!MONGO_URI) {
    console.error('MONGO_URI is missing in .env');
    process.exit(1);
  }

  await mongoose.connect(MONGO_URI);
  console.log('Connected to MongoDB Atlas');

  const rawGuests = loadGuestsList();
  const existingDocs = await Guest.find({}, { code: 1 }).lean();
  const usedCodes = new Set(existingDocs.map((g) => g.code));

  const guestsToInsert = rawGuests.map((g) => ({
    name: g.name,
    code: g.code ? String(g.code).trim().toUpperCase() : generateUniqueCode(usedCodes),
    checkedIn: false,
    checkedInAt: null,
  }));

  // Ensure QR output directory exists
  fs.mkdirSync(QR_OUTPUT_DIR, { recursive: true });

  // Insert guests into MongoDB (skip duplicates if code already exists)
  let insertedCount = 0;
  try {
    const result = await Guest.insertMany(guestsToInsert, { ordered: false });
    insertedCount = result.length;
  } catch (err) {
    if (err.insertedDocs) {
      insertedCount = err.insertedDocs.length;
    } else if (err.code === 11000) {
      insertedCount = err.result && err.result.insertedCount ? err.result.insertedCount : 0;
    } else {
      throw err;
    }
  }

  // Generate QR code PNG images
  for (const guest of guestsToInsert) {
    const safeFileName = guest.code.replace(/[^A-Z0-9_-]/gi, '_');
    const filePath = path.join(QR_OUTPUT_DIR, `${safeFileName}.png`);
    await QRCode.toFile(filePath, guest.code, {
      width: 400,
      margin: 2,
      color: {
        dark: '#111827',
        light: '#FFFFFF',
      },
    });
  }

  console.log(`Inserted ${insertedCount} new guests into MongoDB.`);
  console.log(`Generated ${guestsToInsert.length} QR code images in qr_codes/`);
  console.log('Sample codes:');
  guestsToInsert.slice(0, 5).forEach((g) => {
    console.log(`  - ${g.code}: ${g.name}`);
  });

  await mongoose.disconnect();
}

seed().catch(async (err) => {
  console.error('Seed failed:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
