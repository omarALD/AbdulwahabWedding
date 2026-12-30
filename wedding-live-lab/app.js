/**
 * Wedding Live Operations & Command Center — UI Controller
 * Manages Owner Command Center, Host Pager View, and Live Wedding Timeline.
 */
(function () {
  const Data = window.WeddingLabData;
  const Store = window.WeddingLabStore;

  // Local UI state (per-tab)
  const ui = {
    currentView: 'owner',
    selectedHostId: 'h3', // Default to Fahad Al-Otaibi (Hospitality) for immediate rich demo
    soundEnabled: true,
    ownerLogFilter: 'all',
    hostCmdFilter: 'active',
    timelineMode: 'guest', // 'guest' | 'staff'
    composerTargetType: 'all',
    composerPriority: 'normal',
    lastArrivedCmdId: null
  };

  // Helper lookups
  const deptMap = new Map(Data.DEPARTMENTS.map((d) => [d.id, d]));

  function getHost(hostId) {
    return Store.getState().hosts.find((h) => h.id === hostId);
  }

  function getDeptName(deptId) {
    const d = deptMap.get(deptId);
    return d ? d.name : 'غير محدد';
  }

  function getDeptIcon(deptId) {
    const d = deptMap.get(deptId);
    return d ? d.icon : '•';
  }

  function formatTime(ts) {
    if (!ts) return '';
    try {
      return new Intl.DateTimeFormat('ar-SA', {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit'
      }).format(new Date(ts));
    } catch (e) {
      return new Date(ts).toLocaleTimeString();
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function priorityLabel(prio) {
    if (prio === 'emergency') return '🚨 طوارئ';
    if (prio === 'urgent') return '⚡ مستعجل';
    return 'عادي';
  }

  function targetLabel(cmd) {
    if (cmd.targetType === 'all') return '📢 أمر جماعي عام (جميع الأقسام)';
    if (cmd.targetType === 'department') return `${getDeptIcon(cmd.targetId)} قسم: ${getDeptName(cmd.targetId)}`;
    const host = getHost(cmd.targetId);
    return `👤 أمر فردي: ${host ? host.name : 'مضيف'}`;
  }

  function showToast(msg) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'all 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 3200);
  }

  function triggerVisualFlash(priority) {
    const overlay = document.getElementById('alert-flash-overlay');
    if (!overlay) return;
    overlay.className = 'alert-flash-overlay';
    // Force reflow so animation restarts cleanly
    void overlay.offsetWidth;
    overlay.classList.add(`flash-${priority || 'normal'}`);
  }

  // =========================================================================
  // Initialization & URL Query Parsing
  // =========================================================================
  function initFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const v = params.get('view');
    if (v === 'owner' || v === 'host' || v === 'timeline') {
      ui.currentView = v;
    }
    const h = params.get('host');
    if (h && Data.HOSTS.some((item) => item.id === h)) {
      ui.selectedHostId = h;
    }
  }

  function switchView(viewName, updateUrl) {
    ui.currentView = viewName;
    document.querySelectorAll('.role-tab').forEach((btn) => {
      const isActive = btn.dataset.view === viewName;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${viewName}`);
    });

    if (updateUrl !== false) {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('view', viewName);
        if (viewName === 'host') {
          url.searchParams.set('host', ui.selectedHostId);
        } else {
          url.searchParams.delete('host');
        }
        window.history.replaceState({}, '', url.toString());
      } catch (e) {
        // Ignore History API restrictions on file:// origins
      }
    }
    renderAll();
  }

  // =========================================================================
  // Populate Static Dropdowns & Presets
  // =========================================================================
  function populateDropdowns() {
    // Department selector in Owner Composer
    const deptSelect = document.getElementById('cmd-dept-select');
    deptSelect.innerHTML = Data.DEPARTMENTS.map(
      (d) => `<option value="${d.id}">${d.icon} ${escapeHtml(d.name)}</option>`
    ).join('');

    // Host selector in Owner Composer & Host Identity Picker (grouped by department)
    const groupedHtml = Data.DEPARTMENTS.map((dept) => {
      const members = Data.HOSTS.filter((h) => h.departmentId === dept.id);
      const opts = members
        .map((h) => `<option value="${h.id}">${escapeHtml(h.name)} — ${escapeHtml(h.role)}</option>`)
        .join('');
      return `<optgroup label="${dept.icon} ${escapeHtml(dept.name)}">${opts}</optgroup>`;
    }).join('');

    document.getElementById('cmd-host-select').innerHTML = groupedHtml;
    const hostIdSelect = document.getElementById('host-identity-select');
    hostIdSelect.innerHTML = groupedHtml;
    hostIdSelect.value = ui.selectedHostId;

    // Quick Preset Buttons
    const presetsGrid = document.getElementById('quick-presets-grid');
    presetsGrid.innerHTML = Data.QUICK_PRESETS.map((p) => {
      const targetText =
        p.targetType === 'all' ? 'الكل' : getDeptName(p.targetId);
      const extraClass = p.priority === 'emergency' ? 'preset-emergency' : '';
      return `
        <button type="button" class="preset-btn ${extraClass}" data-preset-id="${p.id}">
          <span class="preset-top">
            <span>${p.icon} ${escapeHtml(p.label)}</span>
            <span class="badge badge-${p.priority}">${priorityLabel(p.priority)}</span>
          </span>
          <span class="preset-sub">المستهدف: ${escapeHtml(targetText)}</span>
        </button>
      `;
    }).join('');
  }

  // =========================================================================
  // RENDER: VIEW 1 — OWNER COMMAND CENTER
  // =========================================================================
  function renderOwnerView(state) {
    // 1. Smart Alerts (80% Attendance + Contextual Timeline Suggestion)
    const alertsEl = document.getElementById('owner-smart-alerts');
    const alertsHtml = [];

    const pct = Math.round((state.attendance.current / state.attendance.capacity) * 100);
    if (pct >= 80 && !state.attendance.alert80Dismissed) {
      alertsHtml.push(`
        <div class="smart-alert alert-amber">
          <div class="smart-alert-body">
            <span class="smart-alert-icon">🍽️</span>
            <div>
              <div class="smart-alert-title">تنبيه ذكي: وصل الحضور إلى ${pct}% (${state.attendance.current} / ${state.attendance.capacity} ضيف)</div>
              <div class="smart-alert-sub">هل تود إرسال أمر تجهيز فوري لقسم صالة الطعام استعداداً لفتح العشاء؟</div>
            </div>
          </div>
          <div class="smart-alert-actions">
            <button class="btn-gold btn-sm" data-action="send-dining-80">إرسال أمر لصالة الطعام الآن</button>
            <button class="btn-ghost btn-sm" data-action="dismiss-80">تجاهل</button>
          </div>
        </div>
      `);
    }

    if (state.activeSuggestion) {
      const sug = state.activeSuggestion;
      alertsHtml.push(`
        <div class="smart-alert">
          <div class="smart-alert-body">
            <span class="smart-alert-icon">✨</span>
            <div>
              <div class="smart-alert-title">اقتراح سياقي من جدول العرس</div>
              <div class="smart-alert-sub">${escapeHtml(sug.prompt)}</div>
            </div>
          </div>
          <div class="smart-alert-actions">
            <button class="btn-gold btn-sm" data-action="exec-suggestion">إرسال الأمر المقترح ⚡</button>
            <button class="btn-ghost btn-sm" data-action="dismiss-suggestion">إغلاق</button>
          </div>
        </div>
      `);
    }

    alertsEl.innerHTML = alertsHtml.join('');

    // 2. Attendance Card
    document.getElementById('attendance-current').textContent = state.attendance.current;
    document.getElementById('attendance-capacity').textContent = state.attendance.capacity;
    document.getElementById('attendance-percent-pill').textContent = pct + '%';
    const bar = document.getElementById('attendance-bar');
    bar.style.width = Math.min(100, pct) + '%';
    bar.classList.toggle('high', pct >= 80);

    // 3. Active Milestone Quick Control
    const activeMs = state.timeline.find((m) => m.status === 'active');
    const nextMs = state.timeline.find((m) => m.status === 'upcoming');
    const titleEl = document.getElementById('owner-current-milestone-title');
    const timeEl = document.getElementById('owner-current-milestone-time');
    const descEl = document.getElementById('owner-current-milestone-desc');
    const nextEl = document.getElementById('owner-next-milestone-label');
    const advBtn = document.getElementById('btn-advance-milestone');

    if (activeMs) {
      titleEl.textContent = activeMs.title;
      timeEl.textContent = activeMs.time;
      descEl.textContent = activeMs.guestDescription;
    } else if (nextMs) {
      titleEl.textContent = 'بانتظار بدء الفعالية';
      timeEl.textContent = nextMs.time;
      descEl.textContent = 'اضغط للانتقال إلى أول فقرة في جدول العرس.';
    } else {
      titleEl.textContent = 'انتهت جميع فقرات العرس';
      timeEl.textContent = 'مكتمل ✓';
      descEl.textContent = 'ألف مبروك! تم إتمام جميع مراحل الحفل بنجاح.';
    }

    nextEl.textContent = nextMs ? `${nextMs.time} — ${nextMs.title}` : 'لا توجد فقرات قادمة';
    advBtn.disabled = !activeMs && !nextMs;
    advBtn.textContent = nextMs ? 'الانتقال للمرحلة التالية ←' : activeMs ? 'إنهاء الفقرة الحالية ✓' : 'تم الإتمام ✓';

    // 4. KPIs & Dept Summary
    const totalCmds = state.commands.length;
    let doneCmds = 0;
    state.commands.forEach((c) => {
      const vals = Object.values(c.recipients);
      if (vals.length > 0 && vals.every((r) => r.status === 'completed')) doneCmds++;
    });
    document.getElementById('kpi-total-cmds').textContent = totalCmds;
    document.getElementById('kpi-pending-cmds').textContent = totalCmds - doneCmds;
    document.getElementById('kpi-done-cmds').textContent = doneCmds;

    document.getElementById('owner-dept-summary').innerHTML = Data.DEPARTMENTS.map((d) => {
      const count = state.hosts.filter((h) => h.departmentId === d.id).length;
      return `<span class="dept-mini-pill">${d.icon} ${escapeHtml(d.name)} (${count})</span>`;
    }).join('');

    // 5. Live Command Log
    const logContainer = document.getElementById('owner-command-log');
    const filtered = state.commands.filter((cmd) => {
      const recs = Object.values(cmd.recipients);
      const isAllDone = recs.length > 0 && recs.every((r) => r.status === 'completed');
      if (ui.ownerLogFilter === 'pending') return !isAllDone;
      if (ui.ownerLogFilter === 'completed') return isAllDone;
      return true;
    });

    if (filtered.length === 0) {
      logContainer.innerHTML = `<div class="empty-state">لا توجد أوامر ضمن هذا التصنيف حالياً.</div>`;
      return;
    }

    logContainer.innerHTML = filtered
      .map((cmd) => {
        const entries = Object.entries(cmd.recipients);
        const total = entries.length;
        const ackCount = entries.filter(([, r]) => r.status === 'acknowledged' || r.status === 'completed').length;
        const doneCount = entries.filter(([, r]) => r.status === 'completed').length;
        const allDone = total > 0 && doneCount === total;

        const chips = entries
          .map(([hostId, rec]) => {
            const host = getHost(hostId);
            const name = host ? host.name : hostId;
            let cls = '';
            let icon = '⏳';
            let statusTxt = 'بانتظار';
            if (rec.status === 'acknowledged') {
              cls = 'status-ack';
              icon = '✓';
              statusTxt = 'استلم';
            } else if (rec.status === 'completed') {
              cls = 'status-done';
              icon = '✓✓';
              statusTxt = 'نفّذ';
            }
            return `<span class="recipient-chip ${cls}" title="${statusTxt}">${icon} ${escapeHtml(name)}</span>`;
          })
          .join('');

        return `
          <div class="log-item prio-${cmd.priority} ${allDone ? 'all-done' : ''}">
            <div class="log-item-head">
              <div class="log-badges">
                <span class="badge badge-${cmd.priority}">${priorityLabel(cmd.priority)}</span>
                <span class="badge badge-target">${escapeHtml(targetLabel(cmd))}</span>
              </div>
              <span class="log-time">${formatTime(cmd.createdAt)}</span>
            </div>
            <p class="log-message">${escapeHtml(cmd.message)}</p>
            <div class="log-progress-bar">
              <span>👥 المستلمون: <strong>${total}</strong></span>
              <span>📥 تم الاستلام: <strong>${ackCount}/${total}</strong></span>
              <span>✅ تم التنفيذ: <strong>${doneCount}/${total}</strong></span>
            </div>
            <div class="recipient-chips">${chips}</div>
          </div>
        `;
      })
      .join('');
  }

  // =========================================================================
  // RENDER: VIEW 2 — HOST / STAFF PAGER VIEW
  // =========================================================================
  function getCommandsForHost(state, hostId) {
    return state.commands.filter((cmd) => Boolean(cmd.recipients && cmd.recipients[hostId]));
  }

  function renderHostView(state) {
    const host = getHost(ui.selectedHostId) || state.hosts[0];
    if (!host) return;
    ui.selectedHostId = host.id;

    document.getElementById('host-identity-select').value = host.id;
    document.getElementById('host-avatar').textContent = host.name.trim().charAt(0);
    document.getElementById('host-display-name').textContent = host.name;
    document.getElementById('host-display-dept').textContent = `${getDeptIcon(host.departmentId)} ${getDeptName(host.departmentId)}`;
    document.getElementById('host-display-role').textContent = host.role;

    const activeMs = state.timeline.find((m) => m.status === 'active');
    document.getElementById('host-active-milestone').textContent = activeMs
      ? `${activeMs.time} — ${activeMs.title}`
      : 'لا توجد فقرة نشطة حالياً';

    const myCommands = getCommandsForHost(state, host.id);
    const pendingCount = myCommands.filter((c) => c.recipients[host.id].status !== 'completed').length;
    const doneCount = myCommands.length - pendingCount;

    document.getElementById('host-stat-pending').textContent = pendingCount;
    document.getElementById('host-stat-done').textContent = doneCount;

    // Update top nav badge
    const navBadge = document.getElementById('nav-host-badge');
    navBadge.textContent = pendingCount;
    navBadge.classList.toggle('hidden', pendingCount === 0);

    // Filter feed
    const visible = myCommands.filter((c) => {
      const st = c.recipients[host.id].status;
      if (ui.hostCmdFilter === 'active') return st !== 'completed';
      if (ui.hostCmdFilter === 'completed') return st === 'completed';
      return true;
    });

    const listEl = document.getElementById('host-commands-list');
    if (visible.length === 0) {
      listEl.innerHTML = `<div class="empty-state">لا توجد أوامر في هذه القائمة حالياً — أنت على أتم الاستعداد ✨</div>`;
      return;
    }

    listEl.innerHTML = visible
      .map((cmd) => {
        const rec = cmd.recipients[host.id];
        const isAck = rec.status === 'acknowledged' || rec.status === 'completed';
        const isDone = rec.status === 'completed';
        const justArrivedClass = ui.lastArrivedCmdId === cmd.id ? 'just-arrived' : '';

        return `
          <article class="host-cmd-card prio-${cmd.priority} ${isDone ? 'cmd-done' : ''} ${justArrivedClass}">
            <div class="log-item-head">
              <div class="log-badges">
                <span class="badge badge-${cmd.priority}">${priorityLabel(cmd.priority)}</span>
                <span class="badge badge-target">${escapeHtml(targetLabel(cmd))}</span>
              </div>
              <span class="log-time">${formatTime(cmd.createdAt)}</span>
            </div>

            <div class="host-cmd-msg">${escapeHtml(cmd.message)}</div>

            <div class="host-cmd-actions">
              <button
                type="button"
                class="btn-ack"
                data-host-action="ack"
                data-cmd-id="${cmd.id}"
                ${isAck ? 'disabled' : ''}
              >
                ${isAck ? '✓ تم الاستلام' : '📥 تم الاستلام'}
              </button>
              <button
                type="button"
                class="btn-done"
                data-host-action="done"
                data-cmd-id="${cmd.id}"
                ${isDone ? 'disabled' : ''}
              >
                ${isDone ? '✓✓ تم التنفيذ' : '✅ تم التنفيذ'}
              </button>
            </div>

            ${
              isDone
                ? `<div class="host-cmd-status-note">✓✓ أُنجزت المهمة الساعة ${formatTime(rec.doneAt)}</div>`
                : isAck
                ? `<div class="host-cmd-status-note" style="color:#7DD3FC">✓ تم تأكيد الاستلام الساعة ${formatTime(rec.ackAt)} — جاري التنفيذ...</div>`
                : ''
            }
          </article>
        `;
      })
      .join('');
  }

  // =========================================================================
  // RENDER: VIEW 3 — LIVE WEDDING TIMELINE
  // =========================================================================
  function renderTimelineView(state) {
    const done = state.timeline.filter((m) => m.status === 'completed').length;
    const active = state.timeline.filter((m) => m.status === 'active').length;
    const upcoming = state.timeline.filter((m) => m.status === 'upcoming').length;

    document.getElementById('tl-count-done').textContent = done;
    document.getElementById('tl-count-active').textContent = active;
    document.getElementById('tl-count-upcoming').textContent = upcoming;

    const statusLabels = {
      upcoming: 'لم تبدأ',
      active: 'جارية الآن',
      completed: 'انتهت'
    };

    const listEl = document.getElementById('timeline-list');
    listEl.innerHTML = state.timeline
      .map((item) => {
        const staffBlock =
          ui.timelineMode === 'staff'
            ? `
            <div class="tl-staff-box">
              <div><strong>📋 ملاحظة التحضير (قبل 15 دقيقة):</strong> ${escapeHtml(item.staffPrepNote)}</div>
              <div style="margin-top:6px; color: var(--text-muted);">
                القسم المسؤول: <strong>${getDeptIcon(item.leadDepartmentId)} ${escapeHtml(getDeptName(item.leadDepartmentId))}</strong>
              </div>
              <div class="tl-staff-actions">
                <span class="muted-label">تحديث فوري للحالة (يتزامن مع جميع الشاشات):</span>
                <div class="tl-btn-group">
                  <button class="btn-ghost btn-sm" data-tl-id="${item.id}" data-tl-status="upcoming" ${item.status === 'upcoming' ? 'disabled' : ''}>لم تبدأ</button>
                  <button class="btn-gold btn-sm" data-tl-id="${item.id}" data-tl-status="active" ${item.status === 'active' ? 'disabled' : ''}>▶ جارية الآن</button>
                  <button class="btn-ghost btn-sm" data-tl-id="${item.id}" data-tl-status="completed" ${item.status === 'completed' ? 'disabled' : ''}>✓ انتهت</button>
                </div>
              </div>
            </div>
          `
            : '';

        return `
          <article class="tl-card state-${item.status}">
            <div class="tl-card-head">
              <div class="tl-time-title">
                <span class="tl-time">${escapeHtml(item.time)}</span>
                <h3 class="tl-title">${escapeHtml(item.title)}</h3>
              </div>
              <span class="tl-status-badge ${item.status}">${statusLabels[item.status]}</span>
            </div>
            <p class="tl-desc">${escapeHtml(item.guestDescription)}</p>
            ${staffBlock}
          </article>
        `;
      })
      .join('');
  }

  function renderAll() {
    const state = Store.getState();
    renderOwnerView(state);
    renderHostView(state);
    renderTimelineView(state);
  }

  // =========================================================================
  // Event Listeners & Interactions
  // =========================================================================
  function bindEvents() {
    // Role tab navigation
    document.querySelectorAll('.role-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Open current view in a new tab
    document.getElementById('btn-open-tab').addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('view', ui.currentView);
      if (ui.currentView === 'host') {
        url.searchParams.set('host', ui.selectedHostId);
      }
      window.open(url.toString(), '_blank', 'noopener');
    });

    // Reset Demo
    document.getElementById('btn-reset-demo').addEventListener('click', () => {
      Store.resetDemo();
      showToast('تمت إعادة ضبط التجربة واسترجاع البيانات الافتراضية.');
    });

    // Attendance buttons
    document.getElementById('btn-add-25').addEventListener('click', () => {
      Store.adjustAttendance(25);
    });
    document.getElementById('btn-sub-25').addEventListener('click', () => {
      Store.adjustAttendance(-25);
    });

    // Advance milestone from Owner Command Center
    document.getElementById('btn-advance-milestone').addEventListener('click', () => {
      const next = Store.advanceToNextMilestone();
      if (next) {
        showToast(`تم تفعيل المرحلة: ${next.title}`);
      } else {
        showToast('تم إتمام المرحلة الأخيرة في الجدول.');
      }
    });

    // Smart alerts delegation
    document.getElementById('owner-smart-alerts').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;

      if (action === 'send-dining-80') {
        Store.sendCommand({
          message: 'تنبيه ذكي: تجاوز عدد الضيوف 80% من سعة القاعة — يرجى الاستعداد الكامل لفتح بوفيه العشاء.',
          targetType: 'department',
          targetId: 'dining',
          priority: 'urgent'
        });
        Store.dismissAttendanceAlert();
        showToast('تم إرسال أمر الاستعداد لقسم صالة الطعام.');
      } else if (action === 'dismiss-80') {
        Store.dismissAttendanceAlert();
      } else if (action === 'exec-suggestion') {
        const sug = Store.getState().activeSuggestion;
        if (sug) {
          Store.sendCommand({
            message: sug.message,
            targetType: sug.targetType,
            targetId: sug.targetId,
            priority: sug.priority
          });
          Store.dismissSuggestion();
          showToast('تم إرسال الأمر المقترح بنجاح.');
        }
      } else if (action === 'dismiss-suggestion') {
        Store.dismissSuggestion();
      }
    });

    // Quick preset buttons
    document.getElementById('quick-presets-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('.preset-btn');
      if (!btn) return;
      const preset = Data.QUICK_PRESETS.find((p) => p.id === btn.dataset.presetId);
      if (!preset) return;
      Store.sendCommand({
        message: preset.message,
        targetType: preset.targetType,
        targetId: preset.targetId,
        priority: preset.priority
      });
      showToast(`تم إرسال الأمر السريع: ${preset.label}`);
    });

    // Custom Composer Target Type Switcher
    document.getElementById('target-type-selector').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      ui.composerTargetType = btn.dataset.target;
      document.querySelectorAll('#target-type-selector .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      document.getElementById('dept-picker-group').classList.toggle('hidden', ui.composerTargetType !== 'department');
      document.getElementById('host-picker-group').classList.toggle('hidden', ui.composerTargetType !== 'host');
    });

    // Custom Composer Priority Switcher
    document.getElementById('priority-selector').addEventListener('click', (e) => {
      const btn = e.target.closest('.prio-btn');
      if (!btn) return;
      ui.composerPriority = btn.dataset.priority;
      document.querySelectorAll('#priority-selector .prio-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });

    // Custom Composer Submit
    document.getElementById('custom-command-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('cmd-message-input');
      const msg = input.value.trim();
      if (!msg) return;

      let targetId = null;
      if (ui.composerTargetType === 'department') {
        targetId = document.getElementById('cmd-dept-select').value;
      } else if (ui.composerTargetType === 'host') {
        targetId = document.getElementById('cmd-host-select').value;
      }

      Store.sendCommand({
        message: msg,
        targetType: ui.composerTargetType,
        targetId,
        priority: ui.composerPriority
      });
      input.value = '';
      showToast('تم إرسال الأمر الفوري للطاقم.');
    });

    // Owner Log Filter Pills
    document.getElementById('owner-log-filters').addEventListener('click', (e) => {
      const btn = e.target.closest('.filter-pill');
      if (!btn) return;
      ui.ownerLogFilter = btn.dataset.filter;
      document.querySelectorAll('#owner-log-filters .filter-pill').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderOwnerView(Store.getState());
    });

    // Host Identity Picker
    document.getElementById('host-identity-select').addEventListener('change', (e) => {
      ui.selectedHostId = e.target.value;
      if (ui.currentView === 'host') {
        try {
          const url = new URL(window.location.href);
          url.searchParams.set('host', ui.selectedHostId);
          window.history.replaceState({}, '', url.toString());
        } catch (err) {}
      }
      renderHostView(Store.getState());
    });

    // Host Sound Toggle & Test Beep
    document.getElementById('btn-toggle-sound').addEventListener('click', (e) => {
      ui.soundEnabled = !ui.soundEnabled;
      const btn = e.currentTarget;
      btn.setAttribute('aria-pressed', String(ui.soundEnabled));
      document.getElementById('sound-icon').textContent = ui.soundEnabled ? '🔔' : '🔕';
      document.getElementById('sound-label').textContent = ui.soundEnabled ? 'الصوت مفعّل' : 'الصوت صامت';
    });

    document.getElementById('btn-test-beep').addEventListener('click', () => {
      triggerVisualFlash('urgent');
      if (ui.soundEnabled) Store.AudioAlert.play('urgent');
      showToast('اختبار التنبيه الصوتي والوميض البصري.');
    });

    // Host Feed Filters
    document.getElementById('host-cmd-filters').addEventListener('click', (e) => {
      const btn = e.target.closest('.filter-pill');
      if (!btn) return;
      ui.hostCmdFilter = btn.dataset.filter;
      document.querySelectorAll('#host-cmd-filters .filter-pill').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderHostView(Store.getState());
    });

    // Host ACK / DONE Actions
    document.getElementById('host-commands-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-host-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.hostAction;
      const cmdId = btn.dataset.cmdId;
      const nextStatus = action === 'ack' ? 'acknowledged' : 'completed';
      Store.updateHostCommandStatus(cmdId, ui.selectedHostId, nextStatus);
      showToast(nextStatus === 'acknowledged' ? 'تم إرسال تأكيد الاستلام لصاحب العرس.' : 'تم إرسال تأكيد التنفيذ بنجاح.');
    });

    // Timeline Guest vs Staff Toggle
    document.getElementById('timeline-mode-toggle').addEventListener('click', (e) => {
      const btn = e.target.closest('.mode-btn');
      if (!btn) return;
      ui.timelineMode = btn.dataset.mode;
      document.querySelectorAll('#timeline-mode-toggle .mode-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderTimelineView(Store.getState());
    });

    // Timeline Staff Status Controls
    document.getElementById('timeline-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tl-id]');
      if (!btn || btn.disabled) return;
      Store.setMilestoneStatus(btn.dataset.tlId, btn.dataset.tlStatus);
      showToast('تم تحديث حالة الفقرة ومزامنتها فوراً.');
    });
  }

  // =========================================================================
  // Store Subscription & Real-Time Cross-Tab Reactions
  // =========================================================================
  Store.subscribe((nextState, meta) => {
    // Handle incoming command alert on Host view (or remote command targeting selected host)
    if (meta && meta.kind === 'NEW_COMMAND' && meta.command) {
      const cmd = meta.command;
      const isTargeted = Boolean(cmd.recipients && cmd.recipients[ui.selectedHostId]);
      if (isTargeted) {
        ui.lastArrivedCmdId = cmd.id;
        if (ui.currentView === 'host') {
          triggerVisualFlash(cmd.priority);
          if (ui.soundEnabled) {
            Store.AudioAlert.play(cmd.priority);
          }
          showToast(`أمر جديد (${priorityLabel(cmd.priority)}): ${cmd.message.slice(0, 42)}...`);
        }
      }
    }

    // Notify Owner tab when a Host acknowledges or completes a command remotely
    if (meta && meta.source === 'remote' && meta.kind === 'COMMAND_ACK' && ui.currentView === 'owner') {
      const host = getHost(meta.hostId);
      const name = host ? host.name : 'أحد المضيفين';
      const verb = meta.nextStatus === 'completed' ? 'أنهى تنفيذ الأمر ✓✓' : 'استلم الأمر ✓';
      showToast(`${name} ${verb}`);
    }

    renderAll();
  });

  // Boot
  initFromUrl();
  populateDropdowns();
  bindEvents();
  switchView(ui.currentView, false);
})();
