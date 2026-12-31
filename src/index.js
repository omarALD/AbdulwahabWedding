import { generateQrPng } from './qr.js';

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-admin-pin',
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function getTotalBudget(env) {
  const parsed = parseInt(String(env.TOTAL_BUDGET || '500'), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 500;
}

function getAdminPin(env) {
  return String(env.ADMIN_PIN || '2027').trim();
}

async function constantTimeEqual(a, b) {
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

async function verifyAdminPin(request, url, env) {
  const provided = String(
    request.headers.get('x-admin-pin') || url.searchParams.get('pin') || ''
  ).trim();
  const expected = getAdminPin(env);
  if (!provided) return false;
  return constantTimeEqual(provided, expected);
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

function randomInt(min, maxExclusive) {
  const range = maxExclusive - min;
  const maxUnbiased = Math.floor(0x100000000 / range) * range;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < maxUnbiased) {
      return min + (buf[0] % range);
    }
  }
}

function generateInviteCode() {
  const digits = randomInt(1000, 10000);
  const letter = CODE_LETTERS[randomInt(0, CODE_LETTERS.length)];
  return `W-${digits}${letter}`;
}

function parseHistory(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatInvite(row) {
  const maxGuests = Number(row.max_guests ?? 1);
  const checkedInCount = Number(row.checked_in_count ?? 0);
  return {
    code: row.code,
    name: row.name || '',
    maxGuests,
    checkedInCount,
    remaining: Math.max(0, maxGuests - checkedInCount),
    status: row.status || 'active',
    sent: Boolean(row.sent),
    sentAt: row.sent_at || null,
    revokedAt: row.revoked_at || null,
    refundedSeats: Number(row.refunded_seats ?? 0),
    checkedInAt: row.checked_in_at || null,
    checkInHistory: parseHistory(row.check_in_history),
    createdAt: row.created_at || null,
  };
}

async function ensureBudgetRow(db, totalBudget) {
  await db
    .prepare(
      `INSERT INTO budgets (id, total_budget, issued_seats, updated_at)
       VALUES ('main_budget', ?, 0, ?)
       ON CONFLICT(id) DO UPDATE SET total_budget = excluded.total_budget
       WHERE budgets.total_budget != excluded.total_budget`
    )
    .bind(totalBudget, new Date().toISOString())
    .run();
}

async function getAdminSummary(db, env) {
  const configuredBudget = getTotalBudget(env);
  await ensureBudgetRow(db, configuredBudget);

  const [budgetRow, guestStats, rsvpStats] = await Promise.all([
    db.prepare(`SELECT total_budget, issued_seats FROM budgets WHERE id = 'main_budget'`).first(),
    db
      .prepare(
        `SELECT status,
                COUNT(*) AS cnt,
                COALESCE(SUM(max_guests), 0) AS max_sum,
                COALESCE(SUM(checked_in_count), 0) AS checked_in_sum
         FROM guests
         GROUP BY status`
      )
      .all(),
    db
      .prepare(
        `SELECT category, COUNT(*) AS cnt
         FROM rsvps
         WHERE confirmed = 1
         GROUP BY category`
      )
      .all(),
  ]);

  let activeCount = 0;
  let revokedCount = 0;
  let activeSeats = 0;
  let totalCheckedIn = 0;

  for (const row of guestStats.results || []) {
    totalCheckedIn += Number(row.checked_in_sum || 0);
    if (row.status === 'revoked') {
      revokedCount += Number(row.cnt || 0);
    } else {
      activeCount += Number(row.cnt || 0);
      activeSeats += Number(row.max_sum || 0);
    }
  }

  let rsvpCount = 0;
  let womenRsvpCount = 0;
  let womenBrideRsvpCount = 0;
  for (const row of rsvpStats.results || []) {
    const cnt = Number(row.cnt || 0);
    if (row.category === 'men') rsvpCount = cnt;
    else if (row.category === 'women') womenRsvpCount = cnt;
    else if (row.category === 'women_bride') womenBrideRsvpCount = cnt;
  }

  const totalBudget = budgetRow ? Number(budgetRow.total_budget) : configuredBudget;
  const issuedSeats = budgetRow ? Number(budgetRow.issued_seats) : activeSeats;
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

async function handleRsvp(request, db, category, confirmMsg) {
  const body = await readJsonBody(request);
  const rawDeviceId = body && body.deviceId;
  const confirmed = body && body.confirmed;
  const deviceId = typeof rawDeviceId === 'string' ? rawDeviceId.trim() : '';

  if (!deviceId || deviceId.length > 128) {
    return jsonResponse({ message: 'معرّف الجهاز غير صالح' }, 400);
  }
  if (typeof confirmed !== 'boolean') {
    return jsonResponse({ message: 'قيمة confirmed يجب أن تكون true أو false' }, 400);
  }

  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO rsvps (category, device_id, confirmed, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(category, device_id)
       DO UPDATE SET confirmed = excluded.confirmed, updated_at = excluded.updated_at`
    )
    .bind(category, deviceId, confirmed ? 1 : 0, now)
    .run();

  return jsonResponse({
    message: confirmed ? confirmMsg : 'تم التراجع عن تأكيد الحضور',
    deviceId,
    confirmed,
    updatedAt: now,
  });
}

async function handleApi(request, url, env) {
  const method = request.method.toUpperCase();
  const pathname = url.pathname;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // Health endpoints
  if (method === 'GET' && (pathname === '/health' || pathname === '/api/health')) {
    return jsonResponse({
      status: 'ok',
      message: 'Backend is running on Cloudflare!',
    });
  }

  const db = env.DB;
  if (!db) {
    return jsonResponse({ message: 'قاعدة البيانات غير مرتبطة (D1 binding DB مفقود)' }, 500);
  }

  // ========================
  // Admin API Endpoints
  // ========================
  if (pathname.startsWith('/api/admin/')) {
    const authed = await verifyAdminPin(request, url, env);
    if (!authed) {
      return jsonResponse({ message: 'رمز الإدارة غير صحيح' }, 401);
    }

    // POST /api/admin/verify
    if (pathname === '/api/admin/verify' && method === 'POST') {
      return jsonResponse({ ok: true });
    }

    // GET /api/admin/summary
    if (pathname === '/api/admin/summary' && method === 'GET') {
      const summary = await getAdminSummary(db, env);
      return jsonResponse(summary);
    }

    // GET /api/admin/invites
    if (pathname === '/api/admin/invites' && method === 'GET') {
      const status = String(url.searchParams.get('status') || 'all').trim();
      const maxGuestsRaw = url.searchParams.get('maxGuests');
      const maxGuestsParam = maxGuestsRaw ? parseInt(maxGuestsRaw, 10) : null;
      const search = String(url.searchParams.get('search') || '').trim();
      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit') || '50', 10) || 50));

      const whereClauses = [];
      const bindings = [];

      if (status === 'active' || status === 'revoked') {
        whereClauses.push('status = ?');
        bindings.push(status);
      }
      if (maxGuestsParam && Number.isInteger(maxGuestsParam) && maxGuestsParam > 0) {
        whereClauses.push('max_guests = ?');
        bindings.push(maxGuestsParam);
      }
      if (search) {
        const likePattern = `%${search.replace(/[%_\\]/g, '\\$&')}%`;
        whereClauses.push("(code LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\')");
        bindings.push(likePattern, likePattern);
      }

      const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const offset = (page - 1) * limit;

      const [rowsResult, countRow, summary] = await Promise.all([
        db
          .prepare(
            `SELECT * FROM guests ${whereSql} ORDER BY created_at DESC, code DESC LIMIT ? OFFSET ?`
          )
          .bind(...bindings, limit, offset)
          .all(),
        db
          .prepare(`SELECT COUNT(*) AS total FROM guests ${whereSql}`)
          .bind(...bindings)
          .first(),
        getAdminSummary(db, env),
      ]);

      const totalItems = Number(countRow?.total || 0);
      return jsonResponse({
        invites: (rowsResult.results || []).map(formatInvite),
        pagination: {
          page,
          limit,
          totalItems,
          totalPages: Math.max(1, Math.ceil(totalItems / limit)),
        },
        summary,
      });
    }

    // POST /api/admin/invites
    if (pathname === '/api/admin/invites' && method === 'POST') {
      const body = await readJsonBody(request);
      const maxGuests = parseInt(body && body.maxGuests, 10);
      const rawName = body && typeof body.name === 'string' ? body.name.trim() : '';
      const name = rawName.slice(0, 120);

      if (!Number.isInteger(maxGuests) || maxGuests < 1 || maxGuests > 10) {
        return jsonResponse(
          { message: 'وزن البطاقة يجب أن يكون رقماً صحيحاً بين 1 و 10' },
          400
        );
      }

      const totalBudget = getTotalBudget(env);
      await ensureBudgetRow(db, totalBudget);

      const now = new Date().toISOString();
      const reserveResult = await db
        .prepare(
          `UPDATE budgets
           SET issued_seats = issued_seats + ?, updated_at = ?
           WHERE id = 'main_budget' AND issued_seats + ? <= total_budget`
        )
        .bind(maxGuests, now, maxGuests)
        .run();

      if (!reserveResult.meta?.changes) {
        const summary = await getAdminSummary(db, env);
        return jsonResponse(
          { message: 'الرصيد المتاح لا يكفي لتوليد هذه البطاقة', summary },
          409
        );
      }

      let createdRow = null;
      try {
        for (let attempt = 0; attempt < 5; attempt++) {
          const code = generateInviteCode();
          try {
            await db
              .prepare(
                `INSERT INTO guests (
                   code, name, max_guests, checked_in_count, checked_in,
                   checked_in_at, status, sent, sent_at, revoked_at,
                   refunded_seats, check_in_history, created_at, updated_at
                 ) VALUES (?, ?, ?, 0, 0, NULL, 'active', 0, NULL, NULL, 0, '[]', ?, ?)`
              )
              .bind(code, name, maxGuests, now, now)
              .run();

            createdRow = await db.prepare('SELECT * FROM guests WHERE code = ?').bind(code).first();
            break;
          } catch (err) {
            if (String(err?.message || '').includes('UNIQUE')) continue;
            throw err;
          }
        }

        if (!createdRow) {
          throw new Error('Failed to generate unique invite code');
        }
      } catch (err) {
        await db
          .prepare(
            `UPDATE budgets SET issued_seats = MAX(0, issued_seats - ?), updated_at = ? WHERE id = 'main_budget'`
          )
          .bind(maxGuests, new Date().toISOString())
          .run()
          .catch(() => {});
        throw err;
      }

      const summary = await getAdminSummary(db, env);
      return jsonResponse(
        {
          message: 'تم توليد البطاقة بنجاح',
          invite: formatInvite(createdRow),
          summary,
        },
        201
      );
    }

    // Match /api/admin/invites/:code/:action
    const inviteActionMatch = pathname.match(/^\/api\/admin\/invites\/([^/]+)\/([^/]+)$/);
    if (inviteActionMatch) {
      const code = decodeURIComponent(inviteActionMatch[1]).trim().toUpperCase();
      const action = inviteActionMatch[2];

      if (!code) {
        return jsonResponse({ message: 'كود البطاقة غير صالح' }, 400);
      }

      // POST /api/admin/invites/:code/revoke
      if (action === 'revoke' && method === 'POST') {
        const body = await readJsonBody(request);
        const confirm = Boolean(body && body.confirm === true);

        const existing = await db.prepare('SELECT * FROM guests WHERE code = ?').bind(code).first();
        if (!existing) {
          return jsonResponse({ message: 'البطاقة غير موجودة' }, 404);
        }

        if (existing.status === 'revoked') {
          const summary = await getAdminSummary(db, env);
          return jsonResponse(
            { message: 'البطاقة ملغاة مسبقاً', alreadyRevoked: true, summary },
            409
          );
        }

        const maxGuests = Number(existing.max_guests || 1);
        const checkedInCount = Number(existing.checked_in_count || 0);
        const remaining = Math.max(0, maxGuests - checkedInCount);

        if ((checkedInCount > 0 || Boolean(existing.sent)) && !confirm) {
          return jsonResponse(
            {
              requiresConfirmation: true,
              checkedInCount,
              sent: Boolean(existing.sent),
              maxGuests,
              remaining,
              message:
                checkedInCount > 0
                  ? `دخل من هذه البطاقة (${checkedInCount}) من أصل (${maxGuests}) بالفعل. سيتم إلغاء البطاقة وإرجاع المتبقي فقط (${remaining}) للرصيد المتاح.`
                  : 'هذه البطاقة محدّدة كمُرسلة مسبقاً. هل أنت متأكد من إلغائها وإرجاع مقاعدها للرصيد المتاح؟',
            },
            409
          );
        }

        const now = new Date().toISOString();
        const revokeRes = await db
          .prepare(
            `UPDATE guests
             SET status = 'revoked', revoked_at = ?, refunded_seats = ?, updated_at = ?
             WHERE code = ? AND status = 'active' AND checked_in_count = ?`
          )
          .bind(now, remaining, now, code, checkedInCount)
          .run();

        if (!revokeRes.meta?.changes) {
          return jsonResponse(
            { message: 'تغيّرت حالة البطاقة للتو، يُرجى التحديث وإعادة المحاولة' },
            409
          );
        }

        if (remaining > 0) {
          await db
            .prepare(
              `UPDATE budgets SET issued_seats = MAX(0, issued_seats - ?), updated_at = ? WHERE id = 'main_budget'`
            )
            .bind(remaining, now)
            .run();
        }

        const [revokedRow, summary] = await Promise.all([
          db.prepare('SELECT * FROM guests WHERE code = ?').bind(code).first(),
          getAdminSummary(db, env),
        ]);

        return jsonResponse({
          message:
            remaining > 0
              ? `تم إلغاء البطاقة وإرجاع (${remaining}) مقعد للرصيد المتاح`
              : 'تم إلغاء البطاقة (جميع المقاعد كانت مستخدمة)',
          invite: formatInvite(revokedRow),
          summary,
        });
      }

      // PATCH /api/admin/invites/:code/sent
      if (action === 'sent' && method === 'PATCH') {
        const body = await readJsonBody(request);
        const sent = body && typeof body.sent === 'boolean' ? body.sent : true;
        const now = new Date().toISOString();

        const updateRes = await db
          .prepare(
            `UPDATE guests SET sent = ?, sent_at = ?, updated_at = ? WHERE code = ?`
          )
          .bind(sent ? 1 : 0, sent ? now : null, now, code)
          .run();

        if (!updateRes.meta?.changes) {
          return jsonResponse({ message: 'البطاقة غير موجودة' }, 404);
        }

        const updatedRow = await db.prepare('SELECT * FROM guests WHERE code = ?').bind(code).first();
        return jsonResponse({
          message: sent ? 'تم تعليم البطاقة كمُرسلة' : 'تم إلغاء علامة الإرسال',
          invite: formatInvite(updatedRow),
        });
      }

      // GET /api/admin/invites/:code/qr
      if (action === 'qr' && method === 'GET') {
        const existing = await db
          .prepare('SELECT code FROM guests WHERE code = ?')
          .bind(code)
          .first();

        if (!existing) {
          return jsonResponse({ message: 'البطاقة غير موجودة' }, 404);
        }

        const pngBytes = await generateQrPng(existing.code, { width: 768, margin: 2 });
        const headers = {
          'Content-Type': 'image/png',
          'Cache-Control': 'private, max-age=3600',
          ...CORS_HEADERS,
        };
        if (url.searchParams.get('download') === '1') {
          const safeName = existing.code.replace(/[^A-Z0-9_-]/gi, '_');
          headers['Content-Disposition'] = `attachment; filename="${safeName}.png"`;
        }
        return new Response(pngBytes, { status: 200, headers });
      }

      // POST /api/admin/invites/:code/restore
      if (action === 'restore' && method === 'POST') {
        const existing = await db.prepare('SELECT * FROM guests WHERE code = ?').bind(code).first();
        if (!existing) {
          return jsonResponse({ message: 'البطاقة غير موجودة' }, 404);
        }
        if (existing.status !== 'revoked') {
          const summary = await getAdminSummary(db, env);
          return jsonResponse({ message: 'البطاقة فعالة بالفعل', summary }, 409);
        }

        const seatsToReserve = Math.max(0, Number(existing.refunded_seats || 0));
        const now = new Date().toISOString();
        let reservedSeats = 0;

        if (seatsToReserve > 0) {
          await ensureBudgetRow(db, getTotalBudget(env));
          const reserveRes = await db
            .prepare(
              `UPDATE budgets
               SET issued_seats = issued_seats + ?, updated_at = ?
               WHERE id = 'main_budget' AND issued_seats + ? <= total_budget`
            )
            .bind(seatsToReserve, now, seatsToReserve)
            .run();

          if (!reserveRes.meta?.changes) {
            const summary = await getAdminSummary(db, env);
            return jsonResponse(
              {
                message: `الرصيد المتاح لا يكفي لاستعادة البطاقة (تحتاج ${seatsToReserve} مقعد)`,
                summary,
              },
              409
            );
          }
          reservedSeats = seatsToReserve;
        }

        const restoreRes = await db
          .prepare(
            `UPDATE guests
             SET status = 'active', revoked_at = NULL, refunded_seats = 0, updated_at = ?
             WHERE code = ? AND status = 'revoked'`
          )
          .bind(now, code)
          .run();

        if (!restoreRes.meta?.changes) {
          if (reservedSeats > 0) {
            await db
              .prepare(
                `UPDATE budgets SET issued_seats = MAX(0, issued_seats - ?), updated_at = ? WHERE id = 'main_budget'`
              )
              .bind(reservedSeats, new Date().toISOString())
              .run()
              .catch(() => {});
          }
          return jsonResponse({ message: 'تغيّرت حالة البطاقة، يُرجى التحديث' }, 409);
        }

        const [restoredRow, summary] = await Promise.all([
          db.prepare('SELECT * FROM guests WHERE code = ?').bind(code).first(),
          getAdminSummary(db, env),
        ]);

        return jsonResponse({
          message: 'تمت استعادة البطاقة بنجاح',
          invite: formatInvite(restoredRow),
          summary,
        });
      }

      // POST /api/admin/invites/:code/reset-checkin
      if (action === 'reset-checkin' && method === 'POST') {
        const body = await readJsonBody(request);
        const mode = body && body.mode === 'one' ? 'one' : 'all';

        const existing = await db.prepare('SELECT * FROM guests WHERE code = ?').bind(code).first();
        if (!existing) {
          return jsonResponse({ message: 'البطاقة غير موجودة' }, 404);
        }
        if (existing.status === 'revoked') {
          return jsonResponse({ message: 'لا يمكن تعديل الدخول لبطاقة ملغاة' }, 409);
        }

        const currentCount = Number(existing.checked_in_count || 0);
        if (currentCount <= 0) {
          const summary = await getAdminSummary(db, env);
          return jsonResponse({ message: 'لا يوجد دخول مسجل على هذه البطاقة', summary }, 409);
        }

        let nextCount = 0;
        let nextHistory = [];
        let nextCheckedInAt = null;

        if (mode === 'one') {
          nextCount = Math.max(0, currentCount - 1);
          nextHistory = parseHistory(existing.check_in_history).map((item) => ({ ...item }));
          if (nextHistory.length > 0) {
            const last = nextHistory[nextHistory.length - 1];
            if (last.count > 1) last.count -= 1;
            else nextHistory.pop();
          }
          nextCheckedInAt =
            nextCount > 0 && nextHistory.length > 0
              ? nextHistory[nextHistory.length - 1].at
              : null;
        }

        const now = new Date().toISOString();
        await db
          .prepare(
            `UPDATE guests
             SET checked_in_count = ?, checked_in = ?, checked_in_at = ?,
                 check_in_history = ?, updated_at = ?
             WHERE code = ?`
          )
          .bind(
            nextCount,
            nextCount > 0 ? 1 : 0,
            nextCheckedInAt,
            JSON.stringify(nextHistory),
            now,
            code
          )
          .run();

        const [updatedRow, summary] = await Promise.all([
          db.prepare('SELECT * FROM guests WHERE code = ?').bind(code).first(),
          getAdminSummary(db, env),
        ]);

        return jsonResponse({
          message:
            mode === 'one'
              ? 'تم التراجع عن دخول شخص واحد'
              : 'تم تصفير تسجيل الدخول للبطاقة بالكامل',
          invite: formatInvite(updatedRow),
          summary,
        });
      }
    }
  }

  // ========================
  // Gate Scanner Endpoints
  // ========================

  // POST /api/checkin
  if (pathname === '/api/checkin' && method === 'POST') {
    const body = await readJsonBody(request);
    const rawCode = body && body.code;
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    const rawCount = body && body.count !== undefined ? body.count : 1;
    const count = parseInt(rawCount, 10);

    if (!code) {
      return jsonResponse({ reason: 'invalid_code', message: 'يرجى إرسال كود البطاقة' }, 400);
    }
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      return jsonResponse({ reason: 'invalid_count', message: 'عدد الداخلين غير صالح' }, 400);
    }

    const existing = await db.prepare('SELECT * FROM guests WHERE code = ?').bind(code).first();
    if (!existing) {
      return jsonResponse({ reason: 'not_found', message: 'كود غير صحيح' }, 404);
    }

    if (existing.status === 'revoked') {
      return jsonResponse(
        {
          reason: 'revoked',
          message: 'الباركود ملغي',
          name: existing.name || '',
          code: existing.code,
          revokedAt: existing.revoked_at || null,
        },
        403
      );
    }

    const maxGuests = Number(existing.max_guests || 1);
    const currentCheckedIn = Number(existing.checked_in_count || 0);
    const currentRemaining = Math.max(0, maxGuests - currentCheckedIn);

    if (currentRemaining <= 0) {
      return jsonResponse(
        {
          reason: 'exhausted',
          message: `اكتمل العدد (${maxGuests} من ${maxGuests})`,
          name: existing.name || '',
          code: existing.code,
          checkedInCount: currentCheckedIn,
          maxGuests,
          remaining: 0,
          checkedInAt: existing.checked_in_at || null,
        },
        409
      );
    }

    if (currentCheckedIn + count > maxGuests) {
      return jsonResponse(
        {
          reason: 'exceeds_remaining',
          message: `المتبقي ${currentRemaining} فقط من أصل ${maxGuests}`,
          name: existing.name || '',
          code: existing.code,
          checkedInCount: currentCheckedIn,
          maxGuests,
          remaining: currentRemaining,
        },
        409
      );
    }

    const now = new Date().toISOString();
    const nextHistory = parseHistory(existing.check_in_history);
    nextHistory.push({ count, at: now });

    // Atomic conditional update to guard against concurrent gate scans
    const updateRes = await db
      .prepare(
        `UPDATE guests
         SET checked_in_count = checked_in_count + ?,
             checked_in = 1,
             checked_in_at = ?,
             check_in_history = ?,
             updated_at = ?
         WHERE code = ?
           AND status = 'active'
           AND checked_in_count = ?
           AND checked_in_count + ? <= max_guests`
      )
      .bind(count, now, JSON.stringify(nextHistory), now, code, currentCheckedIn, count)
      .run();

    if (!updateRes.meta?.changes) {
      return jsonResponse(
        { reason: 'conflict', message: 'تغيّرت حالة البطاقة للتو، يُرجى إعادة المسح' },
        409
      );
    }

    const newCheckedInCount = currentCheckedIn + count;
    const remaining = Math.max(0, maxGuests - newCheckedInCount);

    return jsonResponse({
      message: remaining > 0 ? `تم تسجيل دخول +${count}` : 'تم تسجيل الدخول واكتمل العدد',
      name: existing.name || '',
      code: existing.code,
      added: count,
      checkedInCount: newCheckedInCount,
      maxGuests,
      remaining,
      checkedInAt: now,
    });
  }

  // POST /api/checkin/undo
  if (pathname === '/api/checkin/undo' && method === 'POST') {
    const body = await readJsonBody(request);
    const rawCode = body && body.code;
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    const requestedCount =
      body && body.count !== undefined ? parseInt(body.count, 10) : null;

    if (!code) {
      return jsonResponse({ message: 'يرجى إرسال كود البطاقة' }, 400);
    }

    const guest = await db.prepare('SELECT * FROM guests WHERE code = ?').bind(code).first();
    if (!guest) {
      return jsonResponse({ message: 'البطاقة غير موجودة' }, 404);
    }
    if (guest.status === 'revoked') {
      return jsonResponse({ message: 'البطاقة ملغاة' }, 403);
    }

    const currentCount = Number(guest.checked_in_count || 0);
    if (currentCount <= 0) {
      return jsonResponse({ message: 'لا يوجد دخول مسجل للتراجع عنه' }, 409);
    }

    const history = parseHistory(guest.check_in_history).map((item) => ({ ...item }));
    const lastEntryCount =
      history.length > 0 ? Number(history[history.length - 1].count || 1) : 1;
    const undoCount = Math.min(
      currentCount,
      Math.max(
        1,
        Number.isInteger(requestedCount) && requestedCount > 0 ? requestedCount : lastEntryCount
      )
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
    const nextCheckedInAt =
      nextCount > 0 && history.length > 0 ? history[history.length - 1].at : null;
    const now = new Date().toISOString();

    await db
      .prepare(
        `UPDATE guests
         SET checked_in_count = ?, checked_in = ?, checked_in_at = ?,
             check_in_history = ?, updated_at = ?
         WHERE code = ?`
      )
      .bind(nextCount, nextCount > 0 ? 1 : 0, nextCheckedInAt, JSON.stringify(history), now, code)
      .run();

    const maxGuests = Number(guest.max_guests || 1);
    const remaining = Math.max(0, maxGuests - nextCount);

    return jsonResponse({
      message: `تم التراجع عن تسجيل دخول (${undoCount})`,
      code: guest.code,
      name: guest.name || '',
      undone: undoCount,
      checkedInCount: nextCount,
      maxGuests,
      remaining,
    });
  }

  // ========================
  // RSVP & Stats Endpoints
  // ========================
  if (pathname === '/api/rsvp' && method === 'POST') {
    return handleRsvp(request, db, 'men', 'تم تأكيد الحضور بنجاح');
  }

  if (pathname === '/api/rsvp/women' && method === 'POST') {
    return handleRsvp(request, db, 'women', 'تم تأكيد حضوركنّ بنجاح');
  }

  if (pathname === '/api/rsvp/women-bride' && method === 'POST') {
    return handleRsvp(request, db, 'women_bride', 'تم تأكيد حضوركنّ بنجاح');
  }

  if (pathname === '/api/stats' && method === 'GET') {
    const summary = await getAdminSummary(db, env);
    return jsonResponse({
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
  }

  return jsonResponse({ message: 'المسار غير موجود' }, 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    try {
      if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
        return await handleApi(request, url, env);
      }

      // Serve static assets from root, with fallback to /public/* (for admin.html, scanner.html, etc.)
      const assetResponse = await env.ASSETS.fetch(request);
      if (
        assetResponse.status === 404 &&
        (request.method === 'GET' || request.method === 'HEAD') &&
        !url.pathname.startsWith('/public/')
      ) {
        const publicUrl = new URL(`/public${url.pathname}`, url.origin);
        const publicResponse = await env.ASSETS.fetch(new Request(publicUrl, request));
        if (publicResponse.status !== 404) {
          return publicResponse;
        }
      }

      return assetResponse;
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          path: url.pathname,
          method: request.method,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      return jsonResponse({ message: 'حدث خطأ في الخادم، حاول مرة أخرى' }, 500);
    }
  },
};
