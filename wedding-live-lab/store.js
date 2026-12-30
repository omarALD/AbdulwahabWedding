/**
 * Local Real-Time State Store & Cross-Tab Sync Engine
 * Uses localStorage + BroadcastChannel('wedding_live_lab') + storage event fallback
 * Plus Web Audio API synthesized alerts for incoming commands.
 */
window.WeddingLabStore = (function () {
  const STORAGE_KEY = 'wedding_live_lab_state_v1';
  const CHANNEL_NAME = 'wedding_live_lab';
  const TAB_ID = 'tab_' + Math.random().toString(36).slice(2, 10);

  let state = null;
  let channel = null;
  const listeners = new Set();

  // Initialize BroadcastChannel safely
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(CHANNEL_NAME);
    }
  } catch (err) {
    console.warn('BroadcastChannel unavailable, falling back to storage events.', err);
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.timeline) && Array.isArray(parsed.commands)) {
          return parsed;
        }
      }
    } catch (e) {
      console.warn('Failed reading localStorage state, restoring defaults.', e);
    }
    const fresh = window.WeddingLabData.createInitialState();
    saveRaw(fresh);
    return fresh;
  }

  function saveRaw(nextState) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
    } catch (e) {
      console.warn('localStorage write failed:', e);
    }
  }

  function notify(meta) {
    listeners.forEach((fn) => {
      try {
        fn(state, meta || { source: 'local' });
      } catch (e) {
        console.error('Store listener error:', e);
      }
    });
  }

  function commit(mutator, eventMeta) {
    const draft = JSON.parse(JSON.stringify(state));
    mutator(draft);
    draft.updatedAt = Date.now();
    draft.lastEvent = eventMeta ? Object.assign({ at: draft.updatedAt, tabId: TAB_ID }, eventMeta) : null;
    state = draft;
    saveRaw(state);

    if (channel) {
      try {
        channel.postMessage({
          type: 'STATE_SYNC',
          tabId: TAB_ID,
          state: state,
          meta: eventMeta || {}
        });
      } catch (e) {
        console.warn('BroadcastChannel postMessage error:', e);
      }
    }

    notify(Object.assign({ source: 'local' }, eventMeta || {}));
  }

  // Listen to BroadcastChannel messages from other tabs
  if (channel) {
    channel.onmessage = function (ev) {
      const data = ev.data;
      if (!data || data.tabId === TAB_ID) return;
      if (data.type === 'STATE_SYNC' && data.state) {
        state = data.state;
        notify(Object.assign({ source: 'remote' }, data.meta || {}));
      }
    };
  }

  // Fallback for environments where storage event fires across tabs
  window.addEventListener('storage', function (ev) {
    if (ev.key !== STORAGE_KEY || !ev.newValue) return;
    try {
      const incoming = JSON.parse(ev.newValue);
      if (incoming && (!state || incoming.updatedAt > state.updatedAt)) {
        state = incoming;
        notify(Object.assign({ source: 'remote' }, incoming.lastEvent || {}));
      }
    } catch (e) {
      // ignore malformed storage event
    }
  });

  // Helper: Resolve target host IDs for a command
  function resolveRecipientIds(targetType, targetId, hostsList) {
    const list = hostsList || state.hosts;
    if (targetType === 'all') {
      return list.map((h) => h.id);
    }
    if (targetType === 'department') {
      return list.filter((h) => h.departmentId === targetId).map((h) => h.id);
    }
    if (targetType === 'host') {
      return list.filter((h) => h.id === targetId).map((h) => h.id);
    }
    return [];
  }

  // Actions
  function sendCommand({ message, targetType, targetId, priority }) {
    const trimmed = (message || '').trim();
    if (!trimmed) return null;

    const cmdId = 'cmd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const recipientIds = resolveRecipientIds(targetType, targetId);
    const recipients = {};
    recipientIds.forEach((id) => {
      recipients[id] = { status: 'pending', ackAt: null, doneAt: null };
    });

    const newCmd = {
      id: cmdId,
      message: trimmed,
      targetType: targetType || 'all',
      targetId: targetId || null,
      priority: priority || 'normal',
      createdAt: Date.now(),
      recipients
    };

    commit(
      (draft) => {
        draft.commands.unshift(newCmd);
      },
      { kind: 'NEW_COMMAND', command: newCmd }
    );

    return newCmd;
  }

  function updateHostCommandStatus(commandId, hostId, nextStatus) {
    commit(
      (draft) => {
        const cmd = draft.commands.find((c) => c.id === commandId);
        if (!cmd || !cmd.recipients[hostId]) return;
        const rec = cmd.recipients[hostId];
        const now = Date.now();
        if (nextStatus === 'acknowledged') {
          rec.status = 'acknowledged';
          if (!rec.ackAt) rec.ackAt = now;
        } else if (nextStatus === 'completed') {
          rec.status = 'completed';
          if (!rec.ackAt) rec.ackAt = now;
          rec.doneAt = now;
        }
      },
      { kind: 'COMMAND_ACK', commandId, hostId, nextStatus }
    );
  }

  function setMilestoneStatus(milestoneId, status) {
    commit(
      (draft) => {
        const item = draft.timeline.find((m) => m.id === milestoneId);
        if (!item) return;

        // If activating a milestone, mark previous active milestones as completed for smooth UX
        if (status === 'active') {
          draft.timeline.forEach((m) => {
            if (m.id !== milestoneId && m.status === 'active') {
              m.status = 'completed';
            }
          });
          if (item.suggestion) {
            draft.activeSuggestion = Object.assign({ id: 'sug_' + Date.now(), milestoneId }, item.suggestion);
          }
        }
        item.status = status;
      },
      { kind: 'TIMELINE_UPDATE', milestoneId, status }
    );
  }

  function advanceToNextMilestone() {
    const activeIdx = state.timeline.findIndex((m) => m.status === 'active');
    let nextIdx = -1;
    if (activeIdx >= 0 && activeIdx + 1 < state.timeline.length) {
      nextIdx = activeIdx + 1;
    } else if (activeIdx === -1) {
      nextIdx = state.timeline.findIndex((m) => m.status === 'upcoming');
    }

    if (nextIdx >= 0) {
      setMilestoneStatus(state.timeline[nextIdx].id, 'active');
      return state.timeline[nextIdx];
    } else if (activeIdx >= 0) {
      // Last milestone is active -> complete it
      setMilestoneStatus(state.timeline[activeIdx].id, 'completed');
      return null;
    }
    return null;
  }

  function dismissSuggestion() {
    commit(
      (draft) => {
        draft.activeSuggestion = null;
      },
      { kind: 'DISMISS_SUGGESTION' }
    );
  }

  function adjustAttendance(delta) {
    commit(
      (draft) => {
        const nextVal = Math.max(0, Math.min(draft.attendance.capacity, draft.attendance.current + delta));
        const prevPct = (draft.attendance.current / draft.attendance.capacity) * 100;
        const nextPct = (nextVal / draft.attendance.capacity) * 100;
        draft.attendance.current = nextVal;
        // Re-arm 80% alert if dropped below 80%
        if (nextPct < 80) {
          draft.attendance.alert80Dismissed = false;
        } else if (prevPct < 80 && nextPct >= 80) {
          draft.attendance.alert80Dismissed = false;
        }
      },
      { kind: 'ATTENDANCE_UPDATE', delta }
    );
  }

  function dismissAttendanceAlert() {
    commit(
      (draft) => {
        draft.attendance.alert80Dismissed = true;
      },
      { kind: 'DISMISS_ATTENDANCE_ALERT' }
    );
  }

  function resetDemo() {
    const fresh = window.WeddingLabData.createInitialState();
    state = fresh;
    saveRaw(state);
    if (channel) {
      try {
        channel.postMessage({
          type: 'STATE_SYNC',
          tabId: TAB_ID,
          state: state,
          meta: { kind: 'RESET_DEMO' }
        });
      } catch (e) {}
    }
    notify({ source: 'local', kind: 'RESET_DEMO' });
  }

  // Web Audio API Alert Sound Synthesizer
  const AudioAlert = (function () {
    let ctx = null;

    function getCtx() {
      if (!ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) ctx = new AudioCtx();
      }
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return ctx;
    }

    function playTone(freq, startOffset, duration, type, gainVal) {
      const audioCtx = getCtx();
      if (!audioCtx) return;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, audioCtx.currentTime + startOffset);
      gain.gain.setValueAtTime(0.0001, audioCtx.currentTime + startOffset);
      gain.gain.exponentialRampToValueAtTime(gainVal || 0.14, audioCtx.currentTime + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + startOffset + duration);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(audioCtx.currentTime + startOffset);
      osc.stop(audioCtx.currentTime + startOffset + duration + 0.02);
    }

    function play(priority) {
      try {
        if (priority === 'emergency') {
          playTone(880, 0, 0.16, 'sawtooth', 0.12);
          playTone(660, 0.18, 0.16, 'sawtooth', 0.12);
          playTone(880, 0.36, 0.22, 'sawtooth', 0.14);
        } else if (priority === 'urgent') {
          playTone(740, 0, 0.14, 'triangle', 0.14);
          playTone(987.77, 0.16, 0.22, 'triangle', 0.14);
        } else {
          playTone(587.33, 0, 0.15, 'sine', 0.12);
          playTone(880, 0.14, 0.22, 'sine', 0.11);
        }
      } catch (e) {
        // Autoplay policy may block before user interaction
      }
    }

    return { play };
  })();

  // Initialize state immediately
  state = loadState();

  return {
    getState: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    sendCommand,
    updateHostCommandStatus,
    setMilestoneStatus,
    advanceToNextMilestone,
    dismissSuggestion,
    adjustAttendance,
    dismissAttendanceAlert,
    resetDemo,
    AudioAlert,
    hasBroadcastChannel: Boolean(channel)
  };
})();
