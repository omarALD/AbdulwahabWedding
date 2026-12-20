require('dotenv').config();
const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Guest Schema & Model (collection: guests)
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

// Health check endpoint (for UptimeRobot / cron-job.org on Render)
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Check-in endpoint with atomic update
app.post('/api/checkin', async (req, res) => {
  try {
    const rawCode = req.body && req.body.code;
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';

    if (!code) {
      return res.status(400).json({ message: 'يرجى إرسال كود البطاقة' });
    }

    const updatedGuest = await Guest.findOneAndUpdate(
      { code, checkedIn: false },
      { checkedIn: true, checkedInAt: new Date() },
      { new: true }
    );

    if (updatedGuest) {
      return res.status(200).json({
        message: 'تم تسجيل الدخول بنجاح',
        name: updatedGuest.name,
        code: updatedGuest.code,
        checkedInAt: updatedGuest.checkedInAt,
      });
    }

    // Not updated: check whether code exists (already checked in) or does not exist
    const existingGuest = await Guest.findOne({ code }).lean();
    if (existingGuest && existingGuest.checkedIn) {
      return res.status(409).json({
        message: 'البطاقة مستخدمة مسبقاً',
        name: existingGuest.name,
        code: existingGuest.code,
        checkedInAt: existingGuest.checkedInAt,
      });
    }

    return res.status(404).json({ message: 'كود غير صحيح' });
  } catch (err) {
    console.error('Error in /api/checkin:', err);
    return res.status(500).json({ message: 'حدث خطأ في الخادم، حاول مرة أخرى' });
  }
});

// Attendance stats endpoint
app.get('/api/stats', async (req, res) => {
  try {
    const [total, checkedIn] = await Promise.all([
      Guest.countDocuments(),
      Guest.countDocuments({ checkedIn: true }),
    ]);

    return res.json({ checkedIn, total });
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

    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
      console.log(`Scanner UI: http://localhost:${PORT}/scanner.html`);
    });
  } catch (err) {
    console.error('Failed to connect to MongoDB:', err.message);
    process.exit(1);
  }
}

startServer();
