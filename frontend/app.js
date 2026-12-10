'use strict';

// ---------------------------------------------------------------------------
// Ritmo v1.0.0-beta.1 - Single Page Application (100% Vanilla JS, Local-First)
// ---------------------------------------------------------------------------
const localTodayStr = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());

let csrfToken = '';
let activeWorkout = null;
let selectedMonth = localTodayStr().slice(0, 7);
let timerEnd = null;
let timerPaused = false;
let timerRemaining = 0;
let timerInterval = null;
let reminderEnabled = false;
let pushActive = false;

const $ = sel => document.querySelector(sel);
const main = $('#main');
const dialog = $('#dialog');
const dialogContent = $('#dialog-content');
const confirmDialog = $('#confirm-dialog');

const MUSCLE_LABELS = {
  peito: 'Peito',
  costas: 'Costas',
  trapezio: 'Trapézio',
  lombar: 'Lombar',
  ombros: 'Ombros',
  biceps: 'Bíceps',
  triceps: 'Tríceps',
  antebraco: 'Antebraço',
  abdomen: 'Abdômen',
  quadriceps: 'Quadríceps',
  posterior: 'Posterior',
  gluteos: 'Glúteos',
  panturrilha: 'Panturrilha',
  outro: 'Outro'
};

const MUSCLE_ORDER = [
  'peito', 'costas', 'trapezio', 'lombar', 'ombros',
  'biceps', 'triceps', 'antebraco', 'abdomen',
  'quadriceps', 'posterior', 'gluteos', 'panturrilha', 'outro'
];

function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

function normalizeSearch(s) {
  return String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').trim();
}

let messageTimeout = null;
function notify(text, kind = 'info') {
  const box = $('#message');
  box.textContent = text;
  box.dataset.kind = kind;
  box.hidden = false;
  clearTimeout(messageTimeout);
  messageTimeout = setTimeout(() => { box.hidden = true; }, 4500);
}

function confirmAction(text) {
  return new Promise(resolve => {
    $('#confirm-text').textContent = text;
    confirmDialog.showModal();
    const finish = val => {
      cleanup();
      if (confirmDialog.open) confirmDialog.close();
      resolve(val);
    };
    const yes = () => finish(true);
    const no = () => finish(false);
    const cancel = e => { e.preventDefault(); finish(false); };
    function cleanup() {
      $('#confirm-yes').removeEventListener('click', yes);
      $('#confirm-no').removeEventListener('click', no);
      confirmDialog.removeEventListener('cancel', cancel);
    }
    $('#confirm-yes').addEventListener('click', yes);
    $('#confirm-no').addEventListener('click', no);
    confirmDialog.addEventListener('cancel', cancel);
  });
}

async function api(endpoint, method = 'GET', body = null, isForm = false) {
  if (window.RitmoLocalAPI && window.RitmoLocalAPI.enabled) {
    return await window.RitmoLocalAPI.request(endpoint, method, body, isForm);
  }
  const options = {
    method,
    cache: 'no-store',
    headers: { 'X-CSRF-Token': csrfToken }
  };
  if (body) {
    if (isForm) {
      options.body = body;
    } else {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
  }
  const res = await fetch('/api/' + endpoint, options);
  if (!res.ok) {
    let err = 'Erro na requisição.';
    try {
      const data = await res.json();
      if (data && data.error) err = data.error;
    } catch {}
    throw new Error(err);
  }
  return await res.json();
}

function heading(title, subtitle) {
  return `<div class="heading"><div><span class="eyebrow">Ritmo v1.0.0-beta.1</span><h1>${esc(title)}</h1><p class="muted">${esc(subtitle)}</p></div></div>`;
}

// ---------------------------------------------------------------------------
// Timer de Descanso Persistente com Vibração
// ---------------------------------------------------------------------------
function initTimer() {
  const saved = localStorage.getItem('ritmo.timerEnd');
  if (saved) {
    const end = parseInt(saved, 10);
    if (end > Date.now()) {
      timerEnd = end;
      runTimer();
    } else {
      localStorage.removeItem('ritmo.timerEnd');
    }
  }
}

function playRestBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [0, 0.22, 0.44].forEach((offset, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = idx === 2 ? 1046.5 : 880;
      gain.gain.setValueAtTime(0.22, ctx.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + offset);
      osc.stop(ctx.currentTime + offset + 0.19);
    });
  } catch {}
}

function fireRestFinishedNotification() {
  const title = 'Ritmo · Descanso concluído!';
  const body = 'Hora de começar a próxima série.';
  playRestBeep();
  if (navigator.vibrate) navigator.vibrate([250, 120, 250, 120, 400]);

  // Ponte nativa do APK Android (funciona 100% offline com canal de alta prioridade)
  if (window.RitmoAndroid && typeof window.RitmoAndroid.notifyRestFinished === 'function') {
    try {
      window.RitmoAndroid.notifyRestFinished(title, body);
      return;
    } catch {}
  }

  // PWA / Navegador (Service Worker ou Notification API)
  if ('Notification' in window && Notification.permission === 'granted') {
    if ('serviceWorker' in navigator && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready
        .then(reg => reg.showNotification(title, {
          body,
          icon: '/icons/ritmo-192.png',
          badge: '/icons/ritmo-192.png',
          tag: 'ritmo-rest-done',
          renotify: true,
          vibrate: [250, 120, 250, 120, 400]
        }))
        .catch(() => { try { new Notification(title, { body }); } catch {} });
    } else {
      try { new Notification(title, { body }); } catch {}
    }
  }
}

function startTimer(seconds) {
  if (!seconds || seconds <= 0) return;
  if ('Notification' in window && Notification.permission === 'default' && !(window.RitmoAndroid)) {
    Notification.requestPermission().catch(() => {});
  }
  timerEnd = Date.now() + seconds * 1000;
  timerPaused = false;
  localStorage.setItem('ritmo.timerEnd', timerEnd);
  runTimer();
}

function stopTimer() {
  clearInterval(timerInterval);
  localStorage.removeItem('ritmo.timerEnd');
  $('#timer').hidden = true;
  document.body.classList.remove('has-timer');
}

function runTimer() {
  clearInterval(timerInterval);
  const timerBox = $('#timer');
  const clock = $('#clock');
  const toggleBtn = $('#timer-toggle');
  timerBox.hidden = false;
  document.body.classList.add('has-timer');
  toggleBtn.textContent = timerPaused ? 'Continuar' : 'Pausar';

  const updateTick = () => {
    if (timerPaused) return;
    const diff = Math.max(0, Math.ceil((timerEnd - Date.now()) / 1000));
    const m = String(Math.floor(diff / 60)).padStart(2, '0');
    const s = String(diff % 60).padStart(2, '0');
    clock.textContent = `${m}:${s}`;

    if (diff <= 0) {
      stopTimer();
      fireRestFinishedNotification();
      notify('Descanso concluído! Hora da próxima série.', 'success');
    }
  };

  updateTick();
  timerInterval = setInterval(updateTick, 400);

  toggleBtn.onclick = () => {
    if (timerPaused) {
      timerEnd = Date.now() + timerRemaining * 1000;
      localStorage.setItem('ritmo.timerEnd', timerEnd);
      timerPaused = false;
      toggleBtn.textContent = 'Pausar';
      updateTick();
    } else {
      timerRemaining = Math.max(0, Math.ceil((timerEnd - Date.now()) / 1000));
      timerPaused = true;
      toggleBtn.textContent = 'Continuar';
    }
  };

  $('#timer-skip').onclick = stopTimer;
}

// ---------------------------------------------------------------------------
// Notificações Web Push (RFC 8291 / 8292)
// ---------------------------------------------------------------------------
function urlB64ToUint8Array(b64) {
  const p = '='.repeat((4 - (b64.length % 4)) % 4);
  const b = (b64 + p).replace(/-/g, '+').replace(/_/g, '/');
  const r = window.atob(b);
  const a = new Uint8Array(r.length);
  for (let i = 0; i < r.length; ++i) a[i] = r.charCodeAt(i);
  return a;
}

async function syncPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const res = await api('push/public_key');
      if (!res.publicKey) return false;
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(res.publicKey)
      });
    }
    await api('push/subscribe', 'POST', sub.toJSON ? sub.toJSON() : JSON.parse(JSON.stringify(sub)));
    pushActive = true;
    return true;
  } catch (e) {
    console.warn('Push error:', e);
    pushActive = false;
    return false;
  }
}

function bindPushControls() {
  const button = $('#reminders-toggle');
  const testBtn = $('#reminders-test');
  const status = $('#reminders-status');
  if (!button || !status) return;

  const supported = window.isSecureContext && 'Notification' in window;
  const update = () => {
    button.disabled = !supported;
    button.textContent = reminderEnabled ? 'Desativar notificações' : 'Ativar notificações';
    if (testBtn) testBtn.hidden = !reminderEnabled;
    status.textContent = !supported
      ? 'Notificações exigem contexto seguro (HTTPS).'
      : reminderEnabled
        ? (pushActive ? 'Notificações Push ativas (mesmo com o app fechado).' : 'Notificações ativas.')
        : 'Receba lembretes dos seus treinos agendados.';
  };

  button.onclick = async () => {
    if (reminderEnabled) {
      reminderEnabled = false;
      pushActive = false;
      try {
        const reg = await navigator.serviceWorker?.ready;
        const sub = await reg?.pushManager?.getSubscription();
        if (sub) {
          await api('push/unsubscribe', 'POST', { endpoint: sub.endpoint });
          await sub.unsubscribe();
        }
      } catch {}
      update();
      notify('Notificações desativadas.');
      return;
    }
    try {
      button.disabled = true;
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        reminderEnabled = false;
        update();
        notify('Permissão de notificação não concedida.', 'danger');
        return;
      }
      reminderEnabled = true;
      const ok = await syncPush();
      update();
      notify(ok ? 'Notificações Push ativadas!' : 'Notificações locais ativadas.', 'success');
    } catch {
      status.textContent = 'Erro ao configurar notificações.';
    } finally {
      button.disabled = false;
    }
  };

  if (testBtn) {
    testBtn.onclick = async () => {
      try {
        testBtn.disabled = true;
        await syncPush();
        const res = await api('push/test', 'POST', {});
        if (res.sent > 0) {
          notify('Notificação de teste enviada!', 'success');
        } else {
          new Notification('Ritmo · Teste Local', { body: 'Suas notificações estão ativas!' });
          notify('Notificação local disparada.', 'success');
        }
      } catch (err) {
        notify(err.message, 'danger');
      } finally {
        testBtn.disabled = false;
      }
    };
  }

  if (supported && Notification.permission === 'granted') {
    reminderEnabled = true;
    navigator.serviceWorker?.ready
      .then(reg => reg.pushManager.getSubscription())
      .then(sub => { if (sub) pushActive = true; update(); })
      .catch(() => update());
  } else {
    update();
  }
}

// ---------------------------------------------------------------------------
// Micro-Gráfico Minimalista SVG (Zero Libs)
// ---------------------------------------------------------------------------
function renderWeightSvg(metrics) {
  if (!metrics || metrics.length < 2) return '';
  const sorted = [...metrics].reverse(); // cronológico crescente
  const weights = sorted.map(m => m.weight);
  const minW = Math.min(...weights);
  const maxW = Math.max(...weights);
  const range = (maxW - minW) || 1;

  const width = 600;
  const height = 140;
  const paddingX = 45;
  const paddingY = 25;

  const points = sorted.map((m, i) => {
    const x = paddingX + (i / (sorted.length - 1)) * (width - paddingX * 2);
    const y = height - paddingY - ((m.weight - minW) / range) * (height - paddingY * 2);
    return { x: x.toFixed(1), y: y.toFixed(1), w: m.weight, date: m.recorded_at.slice(5).split('-').reverse().join('/') };
  });

  const polyline = points.map(p => `${p.x},${p.y}`).join(' ');

  return `
    <div class="card" style="margin-top:20px;">
      <h3 style="margin-bottom:8px;">Curva de Massa Corporal</h3>
      <svg class="micro-chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
        <line x1="${paddingX}" y1="${paddingY}" x2="${width - paddingX}" y2="${paddingY}" stroke="#333" stroke-dasharray="4"/>
        <line x1="${paddingX}" y1="${height - paddingY}" x2="${width - paddingX}" y2="${height - paddingY}" stroke="#333" stroke-dasharray="4"/>
        <text x="4" y="${paddingY + 4}">${maxW.toFixed(1)}kg</text>
        <text x="4" y="${height - paddingY + 4}">${minW.toFixed(1)}kg</text>
        <polyline points="${polyline}" />
        ${points.map(p => `<circle cx="${p.x}" cy="${p.y}" r="4.5"><title>${p.date}: ${p.w} kg</title></circle>`).join('')}
      </svg>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// VIEW 1: Dashboard / Início (#inicio) — P0 "Treino de hoje"
// ---------------------------------------------------------------------------
async function dashboardView() {
  const todayStr = localTodayStr();
  main.innerHTML = heading('Treino de hoje', 'Carregando estado do seu treino…') + `
    <section class="hero" aria-busy="true">
      <div>
        <span class="eyebrow">Carregando</span>
        <h2>Consultando o servidor…</h2>
        <p>Buscando seus agendamentos, rotinas e treinos do mês.</p>
      </div>
    </section>
  `;

  let active, monthData, routines, monthWorkouts, todayState, weekMuscles;
  try {
    [active, monthData, routines, monthWorkouts, todayState, weekMuscles] = await Promise.all([
      api('workouts/active'),
      api(`calendar/month?month=${selectedMonth}`),
      api('routines'),
      api(`workouts?month=${selectedMonth}`),
      api(`calendar/day/${todayStr}`),
      api('calendar/week-muscles').catch(() => ({ days: 7, workouts_count: 0, primary: [], secondary: [] }))
    ]);
  } catch (err) {
    main.innerHTML = heading('Treino de hoje', 'Falha ao consultar o servidor local.') + `
      <section class="connection-error-card" role="alert">
        <span class="eyebrow" style="color:var(--danger-ink);">⚠ Falha de conexão</span>
        <h2>Não foi possível carregar seus treinos agora</h2>
        <p class="muted">${esc(err.message || 'Verifique se o servidor do Ritmo está ativo e tente novamente.')}</p>
        <div class="actions" style="margin-top:16px;">
          <button type="button" id="btn-retry-dashboard">Tentar novamente</button>
        </div>
      </section>
    `;
    const retry = $('#btn-retry-dashboard');
    if (retry) retry.onclick = () => dashboardView();
    return;
  }

  activeWorkout = active;

  const trainedSet = new Set(monthData.trained_dates || []);
  const scheduledSet = new Set(monthData.scheduled_dates || []);
  const [year, month] = selectedMonth.split('-').map(Number);
  const monthDate = new Date(year, month - 1, 2);
  const monthName = monthDate.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });

  const firstDay = new Date(year, month - 1, 1).getDay();
  const daysInMonth = new Date(year, month, 0).getDate();

  let calHtml = '<div class="calendar">';
  ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].forEach(d => {
    calHtml += `<span class="weekday">${d}</span>`;
  });
  for (let i = 0; i < firstDay; i++) calHtml += '<span></span>';
  for (let day = 1; day <= daysInMonth; day++) {
    const dStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    let cls = [];
    if (trainedSet.has(dStr)) cls.push('trained');
    if (scheduledSet.has(dStr)) cls.push('scheduled');
    if (dStr === todayStr) cls.push('today');
    calHtml += `<button type="button" class="${cls.join(' ')}" data-cal-day="${dStr}" aria-label="${day} de ${monthName}">${day}</button>`;
  }
  calHtml += '</div>';

  // P0: 4 estados claros no primeiro enquadramento ("Treino de hoje")
  let heroClass = 'hero';
  let heroEyebrow = 'Dia livre · Sem agendamento';
  let heroTitle = 'Nenhum treino agendado para hoje.';
  let heroDesc = 'Aproveite o descanso ou escolha uma rotina para treinar agora.';
  let heroActionHtml = `<a class="button" href="#rotinas">Escolher rotina →</a>`;

  const todaySched = todayState && todayState.schedules && todayState.schedules[0];
  const todayFinished = todayState && todayState.state === 'today_trained' && todayState.workout ? todayState.workout : null;

  if (active) {
    const doneSets = active.items.reduce((acc, it) => acc + it.sets.filter(s => s.done).length, 0);
    const totalSets = active.items.reduce((acc, it) => acc + it.sets.length, 0);
    heroEyebrow = '● Em andamento';
    heroTitle = esc(active.routine_name);
    heroDesc = `${doneSets} de ${totalSets} séries concluídas. Suas alterações estão salvas — retome de onde parou.`;
    heroActionHtml = `<a class="button" href="#treino">Retomar treino →</a>`;
  } else if (todaySched) {
    const timeStr = todaySched.scheduled_at ? todaySched.scheduled_at.slice(11, 16) : '';
    heroEyebrow = `Agendado para hoje${timeStr ? ' · ' + timeStr : ''}`;
    heroTitle = esc(todaySched.routine_name);
    heroDesc = 'Seu treino de hoje está pronto. Toque abaixo para iniciar imediatamente.';
    heroActionHtml = `<button type="button" id="btn-hero-start-today">Iniciar treino de hoje →</button>`;
  } else if (todayFinished) {
    const doneSets = todayFinished.items.reduce((acc, it) => acc + it.sets.filter(s => s.done).length, 0);
    heroClass = 'hero hero-state-done';
    heroEyebrow = '✓ Concluído hoje';
    heroTitle = esc(todayFinished.routine_name);
    heroDesc = `${todayFinished.items.length} exercícios · ${doneSets} séries concluídas hoje. Bom descanso!`;
    heroActionHtml = `<button type="button" class="secondary" id="btn-hero-view-done">Ver treino concluído</button>`;
  }

  const quickStartHtml = (!active) ? `
    <section class="quick-start-strip" aria-label="Início rápido de treino">
      <div class="quick-start-head">
        <span class="eyebrow">⚡ Início rápido · 1 toque</span>
      </div>
      <div class="quick-start-row">
        <button type="button" class="quick-start-btn quick-start-free" id="btn-start-free-home">
          <strong>⚡ Treino Livre</strong>
          <small>Sem rotina · Monte na hora →</small>
        </button>
        ${routines.map(r => `
          <button type="button" class="quick-start-btn" data-start-routine="${r.id}">
            <strong>${esc(r.name)}</strong>
            <small>${r.items.length} exerc. · Iniciar →</small>
          </button>
        `).join('')}
      </div>
    </section>
  ` : '';

  const weekMapHtml = window.RitmoAnatomy
    ? window.RitmoAnatomy.renderMuscleMap(weekMuscles.primary || [], weekMuscles.secondary || [])
    : '';

  main.innerHTML = heading('Treino de hoje', 'Constância vira evolução.') + `
    <section class="${heroClass}">
      <div>
        <span class="eyebrow">${heroEyebrow}</span>
        <h2>${heroTitle}</h2>
        <p>${heroDesc}</p>
      </div>
      ${heroActionHtml}
    </section>

    ${quickStartHtml}

    <section class="card week-muscle-card" style="margin-bottom:20px;">
      <div class="row">
        <div>
          <span class="eyebrow">Últimos 7 dias</span>
          <h2 style="margin:2px 0 0;">Mapa Muscular da Semana</h2>
        </div>
        <span class="badge">${weekMuscles.workouts_count || 0} treino${(weekMuscles.workouts_count || 0) === 1 ? '' : 's'}</span>
      </div>
      ${(weekMuscles.primary && weekMuscles.primary.length)
        ? `<div style="margin-top:12px;">${weekMapHtml}</div>`
        : `<p class="muted" style="margin:12px 0 6px;"><small>Nenhum treino finalizado nos últimos 7 dias. Assim que você concluir uma sessão, os músculos trabalhados aparecerão destacados abaixo:</small></p><div>${weekMapHtml}</div>`
      }
    </section>

    <div class="stats">
      <div class="stat"><span>Treinos no mês</span><strong>${monthWorkouts.length}</strong></div>
      <div class="stat"><span>Dias treinados</span><strong>${trainedSet.size}</strong></div>
      <div class="stat"><span>Rotinas criadas</span><strong>${routines.length}</strong></div>
    </div>

    <div class="grid">
      <section class="card">
        <div class="row">
          <h2>${esc(monthName)}</h2>
          <input id="month-select" type="month" value="${selectedMonth}" aria-label="Mês do calendário" style="width:auto;">
        </div>
        ${calHtml}
        <p class="muted"><small>● Verde: Concluído &nbsp; ● Dourado: Agendado &nbsp; ▢ Borda: Hoje</small></p>
        <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line);">
          <div class="actions">
            <button id="reminders-toggle" class="secondary compact" type="button">Ativar notificações</button>
            <button id="reminders-test" class="secondary compact" type="button" hidden>Testar Push</button>
          </div>
          <p id="reminders-status" class="muted" style="font-size:12px;margin:8px 0 0;" role="status"></p>
        </div>
      </section>

      <section class="card">
        <h2>Minhas Rotinas</h2>
        ${routines.length ? `
          <div class="routine-list-box">
            ${routines.map(r => `
              <div class="session-row row">
                <div>
                  <strong>${esc(r.name)}</strong>
                  <div class="muted"><small>${esc(r.target_muscle_groups ? r.target_muscle_groups.split(',').map(m => MUSCLE_LABELS[m] || m).join(', ') : 'Geral')} · ${r.items.length} exercícios</small></div>
                </div>
                <button class="secondary compact" data-start-routine="${r.id}">Iniciar</button>
              </div>
            `).join('')}
          </div>
        ` : `<p class="empty">Nenhuma rotina cadastrada ainda. <a href="#rotinas">Criar primeira rotina</a>.</p>`}
      </section>
    </div>
  `;

  bindPushControls();

  const startTodayHeroBtn = $('#btn-hero-start-today');
  if (startTodayHeroBtn && todaySched) {
    startTodayHeroBtn.onclick = async () => {
      startTodayHeroBtn.disabled = true;
      try {
        activeWorkout = await api('workouts', 'POST', {
          routine_id: todaySched.routine_id,
          schedule_id: todaySched.id
        });
        location.hash = '#treino';
      } catch (err) {
        notify(err.message, 'danger');
        startTodayHeroBtn.disabled = false;
      }
    };
  }

  const viewDoneHeroBtn = $('#btn-hero-view-done');
  if (viewDoneHeroBtn) {
    viewDoneHeroBtn.onclick = () => openCalendarDay(todayStr);
  }

  $('#month-select').onchange = e => {
    if (!e.target.value) return;
    selectedMonth = e.target.value;
    dashboardView();
  };

  document.querySelectorAll('[data-cal-day]').forEach(btn => {
    btn.onclick = () => openCalendarDay(btn.dataset.calDay);
  });

  const startFreeHomeBtn = $('#btn-start-free-home');
  if (startFreeHomeBtn) {
    startFreeHomeBtn.onclick = async () => {
      startFreeHomeBtn.disabled = true;
      try {
        activeWorkout = await api('workouts', 'POST', { name: 'Treino Livre' });
        location.hash = '#treino';
      } catch (err) {
        notify(err.message, 'danger');
        startFreeHomeBtn.disabled = false;
      }
    };
  }

  document.querySelectorAll('[data-start-routine]').forEach(btn => {
    btn.onclick = async () => {
      if (activeWorkout) {
        location.hash = '#treino';
        return;
      }
      btn.disabled = true;
      try {
        const w = await api('workouts', 'POST', { routine_id: +btn.dataset.startRoutine });
        activeWorkout = w;
        location.hash = '#treino';
      } catch (err) {
        notify(err.message, 'danger');
        btn.disabled = false;
      }
    };
  });
}

// ---------------------------------------------------------------------------
// MODAL: Matriz de Estados Temporais do Dia (PONTO 7)
// ---------------------------------------------------------------------------
function renderWorkoutSummaryTable(w) {
  return `
    <table class="exercise-table" style="margin-top:10px;">
      <thead><tr><th>Exercício</th><th>Séries Feitas</th><th>Carga Máx</th></tr></thead>
      <tbody>
        ${w.items.map(it => {
          const doneSets = it.sets.filter(s => s.done);
          const maxLoad = doneSets.length ? Math.max(...doneSets.map(s => s.load)) : 0;
          return `<tr><td>${esc(it.name)}</td><td>${doneSets.length} / ${it.sets.length}</td><td>${maxLoad} kg</td></tr>`;
        }).join('')}
      </tbody>
    </table>
    ${w.notes ? `<p class="muted" style="margin-top:10px;"><small>Notas: ${esc(w.notes)}</small></p>` : ''}
  `;
}

async function openCalendarDay(dateStr) {
  dialogContent.innerHTML = '<p>Carregando estado do dia…</p>';
  dialog.showModal();

  try {
    const [dayData, routines] = await Promise.all([
      api(`calendar/day/${dateStr}`),
      api('routines')
    ]);
    const [y, m, d] = dateStr.split('-');
    const formatted = `${d}/${m}/${y}`;

    let body = `<h2>${formatted}</h2>`;

    if (dayData.state === 'past_trained' && dayData.workout) {
      const w = dayData.workout;
      body += `
        <div class="temporal-card temporal-past-trained">
          <span class="eyebrow" style="color:var(--success);">Treino Realizado</span>
          <h3>${esc(w.routine_name)}</h3>
          <p class="muted"><small>Finalizado às ${w.finished_at ? new Date(w.finished_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''}</small></p>
          ${renderWorkoutSummaryTable(w)}
          <div class="actions" style="margin-top:14px;">
            <button type="button" class="danger compact" id="btn-del-workout" data-id="${w.id}">Excluir Registro</button>
          </div>
        </div>
      `;
    } else if (dayData.state === 'past_rest') {
      body += `
        <div class="temporal-card temporal-past-rest">
          <svg style="width:48px;height:48px;fill:none;stroke:var(--muted);stroke-width:1.5;margin-bottom:8px;" viewBox="0 0 24 24"><path d="M20 12V8H6a2 2 0 0 1-2-2c0-1.1.9-2 2-2h12v4"/><path d="M4 6v12c0 1.1.9 2 2 2h14v-4"/><path d="M18 12a2 2 0 0 0-2 2c0 1.1.9 2 2 2h4v-4h-4z"/></svg>
          <h3>Dia de descanso / Nenhum treino realizado</h3>
          <p class="muted">Esta data já passou. Não é permitido criar novos agendamentos no passado.</p>
        </div>
      `;
    } else if (dayData.state === 'today_trained' && dayData.workout) {
      const w = dayData.workout;
      body += `
        <div class="temporal-card temporal-past-trained">
          <span class="eyebrow" style="color:var(--success);">Treino de Hoje Concluído!</span>
          <h3>${esc(w.routine_name)}</h3>
          <p class="muted">Excelente trabalho! O treino de hoje já foi consolidado com sucesso.</p>
          ${renderWorkoutSummaryTable(w)}
          <div class="actions" style="margin-top:14px;">
            <button type="button" class="danger compact" id="btn-del-workout" data-id="${w.id}">Excluir Registro</button>
          </div>
        </div>
      `;
    } else if (dayData.state === 'today_ready') {
      const sched = dayData.schedules && dayData.schedules[0];
      const activeW = dayData.workout && !dayData.workout.finished_at ? dayData.workout : null;
      body += `
        <div class="temporal-card temporal-today-ready">
          <span class="eyebrow" style="color:var(--lime);">${activeW ? 'Treino em Andamento' : 'Treino de Hoje Agendado'}</span>
          <h3>${esc(activeW ? activeW.routine_name : (sched ? sched.routine_name : 'Treino Programado'))}</h3>
          ${sched ? `<p class="muted"><small>Horário agendado: ${sched.scheduled_at.slice(11, 16)}</small></p>` : ''}
          <p>Está na hora de se mover. ${activeW ? 'Retome sua sessão em andamento:' : 'Inicie sua sessão diretamente agora:'}</p>
          <div class="actions" style="margin-top:16px;">
            <button id="btn-start-today" style="width:100%;font-size:16px;padding:14px;">${activeW ? '[ Retomar Treino de Hoje → ]' : '[ Iniciar Treino de Hoje → ]'}</button>
            ${sched && !activeW ? `<button type="button" class="danger compact" id="btn-del-sched" data-id="${sched.id}">Cancelar Agendamento</button>` : ''}
          </div>
        </div>
      `;
    } else {
      // Futuro ou Hoje livre (today_idle, future_scheduled, future_empty)
      body += `
        <div class="temporal-card">
          <h3>${dayData.is_today ? 'Hoje (' + formatted + ')' : 'Agendar Treino para ' + formatted}</h3>
          ${dayData.schedules && dayData.schedules.length ? `
            <div style="margin-bottom:18px;">
              <span class="eyebrow">Agendamento existente:</span>
              <p><strong>${esc(dayData.schedules[0].routine_name)}</strong> às ${dayData.schedules[0].scheduled_at.slice(11, 16)}</p>
              <button class="danger compact" id="btn-del-sched" data-id="${dayData.schedules[0].id}">Excluir Agendamento</button>
            </div>
          ` : routines.length ? `
            <form id="form-schedule" style="margin-top:12px;">
              <label for="sched-routine">Escolha a Rotina:</label>
              <select id="sched-routine" required>
                ${routines.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}
              </select>
              <label for="sched-time">Horário:</label>
              <input id="sched-time" type="time" value="07:00" required>
              <div class="actions" style="margin-top:16px;">
                <button type="submit">+ Agendar Treino</button>
                ${dayData.is_today ? `<button type="button" class="secondary" id="btn-start-direct">Treinar Agora →</button>` : ''}
              </div>
            </form>
          ` : `<p class="empty">Crie uma rotina primeiro na aba Rotinas para poder agendar.</p>`}
        </div>
      `;
    }

    dialogContent.innerHTML = body;

    const startTodayBtn = $('#btn-start-today');
    if (startTodayBtn) {
      startTodayBtn.onclick = async () => {
        if (dayData.workout && !dayData.workout.finished_at) {
          dialog.close();
          activeWorkout = dayData.workout;
          location.hash = '#treino';
          return;
        }
        const sched = dayData.schedules && dayData.schedules[0];
        try {
          const w = await api('workouts', 'POST', {
            routine_id: sched ? sched.routine_id : routines[0].id,
            schedule_id: sched ? sched.id : undefined
          });
          dialog.close();
          activeWorkout = w;
          location.hash = '#treino';
        } catch (err) {
          notify(err.message, 'danger');
        }
      };
    }

    const startDirectBtn = $('#btn-start-direct');
    if (startDirectBtn) {
      startDirectBtn.onclick = async () => {
        const routineId = +$('#sched-routine').value;
        try {
          const w = await api('workouts', 'POST', { routine_id: routineId });
          dialog.close();
          activeWorkout = w;
          location.hash = '#treino';
        } catch (err) {
          notify(err.message, 'danger');
        }
      };
    }

    const delWorkoutBtn = $('#btn-del-workout');
    if (delWorkoutBtn) {
      delWorkoutBtn.onclick = async () => {
        if (!await confirmAction('Excluir este registro de treino permanentemente?')) return;
        try {
          await api(`workouts/${delWorkoutBtn.dataset.id}`, 'DELETE');
          dialog.close();
          dashboardView();
          notify('Registro de treino excluído.');
        } catch (err) {
          notify(err.message, 'danger');
        }
      };
    }

    const delSchedBtn = $('#btn-del-sched');
    if (delSchedBtn) {
      delSchedBtn.onclick = async () => {
        if (!await confirmAction('Deseja excluir este agendamento?')) return;
        try {
          await api(`schedules/${delSchedBtn.dataset.id}`, 'DELETE');
          dialog.close();
          dashboardView();
          notify('Agendamento excluído.');
        } catch (err) {
          notify(err.message, 'danger');
        }
      };
    }

    const schedForm = $('#form-schedule');
    if (schedForm) {
      schedForm.onsubmit = async e => {
        e.preventDefault();
        const routineId = +$('#sched-routine').value;
        const time = $('#sched-time').value;
        const scheduledAt = `${dateStr}T${time}`;
        try {
          await api('schedules', 'POST', { routine_id: routineId, scheduled_at: scheduledAt });
          dialog.close();
          dashboardView();
          notify('Treino agendado com sucesso!', 'success');
        } catch (err) {
          notify(err.message, 'danger');
        }
      };
    }
  } catch (err) {
    dialogContent.innerHTML = `<p class="danger">${esc(err.message)}</p>`;
  }
}

// ---------------------------------------------------------------------------
// VIEW 2: Rotinas Anatômicas (#rotinas)
// ---------------------------------------------------------------------------
async function routinesView() {
  const [routines, allExercises] = await Promise.all([api('routines'), api('exercises')]);

  main.innerHTML = heading('Rotinas de Treino', 'Organize suas sessões por grupos musculares anatômicos.') + `
    <div class="row" style="margin-bottom:20px;">
      <h2>Minhas Fichas</h2>
      <div class="actions">
        <button id="btn-quick-routine" class="secondary">⚡ Criação Rápida</button>
        <button id="btn-new-routine">+ Nova Rotina</button>
      </div>
    </div>

    ${routines.length ? `
      <div class="grid">
        ${routines.map(r => `
          <div class="card">
            <div class="row">
              <h3>${esc(r.name)}</h3>
              <span class="badge">${esc(r.target_muscle_groups ? r.target_muscle_groups.split(',').map(m => MUSCLE_LABELS[m] || m).join(', ') : 'Geral')}</span>
            </div>
            <ol class="routine-list">
              ${r.items.map((it, idx) => `<li><strong>${esc(it.name)}</strong>: ${it.sets} séries × ${it.reps} reps (descanso ${it.rest}s) <button type="button" class="secondary compact" style="margin-left:6px;font-size:11px;padding:3px 8px;min-height:26px;" data-rot-guide="${r.id}:${idx}">Ver execução</button></li>`).join('')}
            </ol>
            <div class="actions">
              <button data-start="${r.id}">Treinar Agora</button>
              <button class="secondary compact" data-quick-add-ex="${r.id}">+ Exercício</button>
              <button class="secondary compact" data-rot-map="${r.id}">Mapa Muscular</button>
              <button class="secondary compact" data-edit="${r.id}">Editar</button>
              <button class="danger compact" data-delete="${r.id}">Excluir</button>
            </div>
          </div>
        `).join('')}
      </div>
    ` : `<p class="empty">Nenhuma rotina encontrada. Comece criando sua primeira rotina ou use a Criação Rápida!</p>`}
  `;

  $('#btn-new-routine').onclick = () => openRoutineEditor();
  $('#btn-quick-routine').onclick = () => openQuickRoutineCreator(allExercises);

  document.querySelectorAll('[data-quick-add-ex]').forEach(b => {
    b.onclick = () => {
      const routine = routines.find(r => r.id === +b.dataset.quickAddEx);
      if (!routine) return;
      openExerciseSelector(allExercises, async pickedList => {
        if (pickedList && pickedList.length) {
          const mergedItems = [
            ...routine.items.map(it => ({
              exercise_id: it.exercise_id,
              sets: it.sets,
              reps: it.reps,
              rest: it.rest
            })),
            ...pickedList.map(ex => ({ exercise_id: ex.id, sets: 3, reps: 10, rest: 90 }))
          ];
          const groups = new Set((routine.target_muscle_groups || '').split(',').filter(Boolean));
          pickedList.forEach(ex => { if (ex.muscle_group) groups.add(ex.muscle_group); });
          try {
            await api(`routines/${routine.id}`, 'PUT', {
              name: routine.name,
              target_muscle_groups: [...groups].join(','),
              items: mergedItems
            });
            dialog.close();
            routinesView();
            notify(`${pickedList.length} exercício(s) adicionado(s) em "${routine.name}"!`, 'success');
            return;
          } catch (err) {
            notify(err.message, 'danger');
          }
        }
        dialog.close();
      }, { multi: true, title: `Adicionar em: ${routine.name}`, doneLabel: 'Salvar na rotina' });
      dialog.showModal();
    };
  });

  document.querySelectorAll('[data-rot-guide]').forEach(b => {
    b.onclick = () => {
      const [rid, idx] = b.dataset.rotGuide.split(':').map(Number);
      const routine = routines.find(r => r.id === rid);
      const item = routine && routine.items[idx];
      if (item) openExerciseGuide(item);
    };
  });

  document.querySelectorAll('[data-rot-map]').forEach(b => {
    b.onclick = () => {
      const routine = routines.find(r => r.id === +b.dataset.rotMap);
      if (!routine) return;
      const primaries = routine.items.map(i => i.muscle_group).filter(Boolean);
      const secondaries = routine.items.flatMap(i => (i.secondary_muscles || '').split(',')).filter(Boolean);
      dialogContent.innerHTML = `
        <span class="eyebrow">Mapa da Rotina</span>
        <h2>${esc(routine.name)}</h2>
        ${window.RitmoAnatomy ? window.RitmoAnatomy.renderMuscleMap(primaries, secondaries) : ''}
      `;
      dialog.showModal();
    };
  });

  document.querySelectorAll('[data-start]').forEach(b => {
    b.onclick = async () => {
      try {
        const w = await api('workouts', 'POST', { routine_id: +b.dataset.start });
        activeWorkout = w;
        location.hash = '#treino';
      } catch (err) {
        notify(err.message, 'danger');
      }
    };
  });

  document.querySelectorAll('[data-edit]').forEach(b => {
    b.onclick = () => {
      const routine = routines.find(r => r.id === +b.dataset.edit);
      openRoutineEditor(routine);
    };
  });

  document.querySelectorAll('[data-delete]').forEach(b => {
    b.onclick = async () => {
      if (!await confirmAction('Excluir esta rotina permanentemente?')) return;
      try {
        await api(`routines/${b.dataset.delete}`, 'DELETE');
        routinesView();
        notify('Rotina excluída.');
      } catch (err) {
        notify(err.message, 'danger');
      }
    };
  });
}

// Criação Rápida de Rotina: nome + seleção múltipla imediata com preview de mapa/execução
function openQuickRoutineCreator(allExercises, preselectedEx = null) {
  let rotName = '';
  const initialPicked = preselectedEx ? [preselectedEx] : [];
  openExerciseSelector(allExercises, async picked => {
    if (!picked || !picked.length) {
      dialog.close();
      return;
    }
    const nameEl = $('#quick-rot-name');
    const finalName = ((nameEl && nameEl.value) || rotName || '').trim() || `Treino ${MUSCLE_LABELS[picked[0].muscle_group] || 'Rápido'}`;
    const groups = [...new Set(picked.map(e => e.muscle_group).filter(Boolean))];
    try {
      await api('routines', 'POST', {
        name: finalName,
        target_muscle_groups: groups.join(','),
        items: picked.map(ex => ({ exercise_id: ex.id, sets: 3, reps: 10, rest: 90 }))
      });
      dialog.close();
      if (location.hash === '#rotinas') routinesView();
      notify(`Rotina "${finalName}" criada com ${picked.length} exercício(s)!`, 'success');
    } catch (err) {
      notify(err.message, 'danger');
    }
  }, {
    multi: true,
    initialPicked,
    title: '⚡ Criar Rotina Rápida',
    doneLabel: 'Criar Rotina',
    extraHeaderHtml: `
      <label for="quick-rot-name" style="margin-top:6px;">Nome da rotina (opcional):</label>
      <input id="quick-rot-name" type="text" placeholder="Ex: Treino A - Peito e Tríceps" maxlength="100" style="margin-bottom:8px;">
    `
  });
  dialog.showModal();
}

// Modal do Editor de Rotinas com Filtro por Chips Anatômicos (PONTO 8 e PONTO 9)
async function openRoutineEditor(existing = null) {
  const exercises = await api('exercises');
  let draftName = existing ? existing.name : '';
  let selectedItems = existing ? JSON.parse(JSON.stringify(existing.items)) : [];
  let selectedMuscles = existing && existing.target_muscle_groups ? existing.target_muscle_groups.split(',').filter(Boolean) : [];

  function syncDraftName() {
    const inp = $('#rot-name');
    if (inp) draftName = inp.value;
  }

  function renderEditor() {
    dialogContent.innerHTML = `
      <h2>${existing ? 'Editar Rotina' : 'Nova Rotina'}</h2>
      <form id="routine-form">
        <label for="rot-name">Nome da Rotina:</label>
        <input id="rot-name" required value="${esc(draftName)}" placeholder="Ex: Treino A - Peito e Tríceps">

        <label>Grupos Musculares Trabalhados:</label>
        <div class="chips">
          ${MUSCLE_ORDER.map(m => `
            <div class="chip ${selectedMuscles.includes(m) ? 'active' : ''}" data-muscle-chip="${m}">
              ${MUSCLE_LABELS[m]}
            </div>
          `).join('')}
        </div>

        <div class="row" style="margin-top:20px;">
          <h3>Exercícios da Rotina (${selectedItems.length})</h3>
          <button type="button" class="secondary compact" id="btn-add-ex">+ Adicionar Exercícios</button>
        </div>

        <div id="routine-items-box" style="margin:12px 0;">
          ${selectedItems.length ? selectedItems.map((it, idx) => `
            <div class="editor-item">
              <strong>${idx + 1}. ${esc(it.name)}</strong>
              <div class="fields" style="margin-top:8px;">
                <div><label>Séries</label><input type="number" min="1" max="20" value="${it.sets}" data-item-field="sets" data-idx="${idx}"></div>
                <div><label>Repetições</label><input type="number" min="1" max="1000" value="${it.reps}" data-item-field="reps" data-idx="${idx}"></div>
                <div><label>Descanso (s)</label><input type="number" min="0" max="600" step="5" value="${it.rest}" data-item-field="rest" data-idx="${idx}"></div>
                <div style="display:flex;align-items:flex-end;"><button type="button" class="danger compact" data-remove-item="${idx}">✕</button></div>
              </div>
            </div>
          `).join('') : '<p class="muted"><small>Nenhum exercício adicionado ainda. Clique em "+ Adicionar Exercícios".</small></p>'}
        </div>

        <div class="actions" style="margin-top:24px;">
          <button type="submit">Salvar Rotina</button>
        </div>
      </form>
    `;

    $('#rot-name').oninput = e => { draftName = e.target.value; };

    document.querySelectorAll('[data-muscle-chip]').forEach(c => {
      c.onclick = () => {
        syncDraftName();
        const m = c.dataset.muscleChip;
        if (selectedMuscles.includes(m)) {
          selectedMuscles = selectedMuscles.filter(x => x !== m);
        } else {
          selectedMuscles.push(m);
        }
        renderEditor();
      };
    });

    document.querySelectorAll('[data-item-field]').forEach(inp => {
      inp.onchange = () => {
        const idx = +inp.dataset.idx;
        const fld = inp.dataset.itemField;
        selectedItems[idx][fld] = +inp.value;
      };
    });

    document.querySelectorAll('[data-remove-item]').forEach(b => {
      b.onclick = () => {
        syncDraftName();
        selectedItems.splice(+b.dataset.removeItem, 1);
        renderEditor();
      };
    });

    $('#btn-add-ex').onclick = () => {
      syncDraftName();
      openExerciseSelector(exercises, pickedList => {
        if (Array.isArray(pickedList) && pickedList.length) {
          pickedList.forEach(item => {
            selectedItems.push({
              exercise_id: item.id,
              name: item.name,
              muscle_group: item.muscle_group,
              sets: 3,
              reps: 10,
              rest: 90
            });
            if (item.muscle_group && !selectedMuscles.includes(item.muscle_group)) {
              selectedMuscles.push(item.muscle_group);
            }
          });
        }
        renderEditor();
      }, { multi: true, title: 'Adicionar Exercícios à Rotina', doneLabel: 'Adicionar selecionados' });
    };

    $('#routine-form').onsubmit = async e => {
      e.preventDefault();
      const name = $('#rot-name').value.trim();
      if (!selectedItems.length) {
        notify('Adicione pelo menos um exercício à rotina.', 'danger');
        return;
      }
      const payload = {
        name,
        target_muscle_groups: selectedMuscles.join(','),
        items: selectedItems
      };
      try {
        if (existing) {
          await api(`routines/${existing.id}`, 'PUT', payload);
        } else {
          await api('routines', 'POST', payload);
        }
        dialog.close();
        routinesView();
        notify('Rotina salva com sucesso!', 'success');
      } catch (err) {
        notify(err.message, 'danger');
      }
    };
  }

  renderEditor();
  dialog.showModal();
}

// Sub-modal seletor de exercícios com seleção múltipla rápida + preview inline de execução e mapa muscular pequeno
function openExerciseSelector(allExercises, onSelect, opts = {}) {
  const multi = opts.multi !== false;
  let activeFilter = 'todos';
  let searchTerm = '';
  let previewExId = null;
  const picked = Array.isArray(opts.initialPicked) ? [...opts.initialPicked] : [];

  dialogContent.innerHTML = `
    <h3>${esc(opts.title || 'Selecionar Exercício')}</h3>
    ${opts.extraHeaderHtml || ''}
    <div class="chips" id="picker-chips"></div>
    <input id="picker-search" type="search" placeholder="Filtrar por nome do exercício..." style="margin:10px 0;">
    <div id="picker-results" class="picker-results-box"></div>
    <div class="actions" style="margin-top:16px;justify-content:space-between;align-items:center;">
      <button type="button" class="secondary" id="btn-cancel-picker">← Voltar</button>
      ${multi ? `<button type="button" id="btn-done-picker">${esc(opts.doneLabel || 'Concluir')} (${picked.length})</button>` : ''}
    </div>
  `;

  function updateDoneBtn() {
    const btn = $('#btn-done-picker');
    if (btn) {
      btn.textContent = `${opts.doneLabel || 'Concluir'} (${picked.length})`;
      btn.disabled = picked.length === 0;
    }
  }

  function updateChips() {
    $('#picker-chips').innerHTML = `
      <div class="chip ${activeFilter === 'todos' ? 'active' : ''}" data-picker-chip="todos">Todos</div>
      ${MUSCLE_ORDER.map(m => `
        <div class="chip ${activeFilter === m ? 'active' : ''}" data-picker-chip="${m}">${MUSCLE_LABELS[m]}</div>
      `).join('')}
    `;
    document.querySelectorAll('[data-picker-chip]').forEach(c => {
      c.onclick = () => {
        activeFilter = c.dataset.pickerChip;
        updateChips();
        updateResults();
      };
    });
  }

  function renderInlinePreview(ex) {
    const mapHtml = window.RitmoAnatomy
      ? window.RitmoAnatomy.renderMuscleMap(ex.muscle_group, ex.secondary_muscles || '', { compact: true })
      : '';
    const animHtml = window.RitmoAnimations
      ? window.RitmoAnimations.renderExerciseAnimation(ex.animation_key || 'cardio_stretch', ex.name)
      : '';
    return `
      <div class="picker-preview-panel">
        <div class="picker-preview-grid">
          <div>
            <span class="eyebrow" style="font-size:10px;">Mapa Muscular</span>
            ${mapHtml}
          </div>
          <div>
            <span class="eyebrow" style="font-size:10px;">Execução</span>
            ${animHtml}
          </div>
        </div>
        ${ex.instructions ? `<p class="muted" style="margin:8px 0 0;font-size:12px;">${esc(ex.instructions)}</p>` : ''}
      </div>
    `;
  }

  function updateResults() {
    if (window.RitmoAnimations) window.RitmoAnimations.stopActiveAnimation();
    const q = normalizeSearch(searchTerm);
    const filtered = allExercises.filter(ex => {
      const matchMuscle = (activeFilter === 'todos') || (ex.muscle_group === activeFilter);
      const matchSearch = !q || normalizeSearch(ex.name).includes(q);
      return matchMuscle && matchSearch;
    });

    const box = $('#picker-results');
    box.innerHTML = filtered.length ? filtered.map(ex => {
      const count = picked.filter(p => p.id === ex.id).length;
      const isOpen = previewExId === ex.id;
      return `
        <div class="picker-item ${count ? 'is-picked' : ''}">
          <div class="row" style="gap:8px;">
            <div style="min-width:0;flex:1;">
              <strong>${esc(ex.name)}</strong>
              <div class="muscle-badges-cell" style="margin-top:4px;">
                <span class="badge" style="font-size:11px;padding:3px 8px;">${MUSCLE_LABELS[ex.muscle_group] || ex.muscle_group}</span>
                ${ex.equipment ? `<small class="muted">${esc(ex.equipment)}</small>` : ''}
              </div>
            </div>
            <div class="actions" style="gap:6px;flex-shrink:0;">
              <button type="button" class="secondary compact" data-preview-id="${ex.id}" title="Ver mapa muscular e execução">${isOpen ? 'Ocultar' : 'Execução'}</button>
              <button type="button" class="compact ${count ? 'secondary' : ''}" data-pick-id="${ex.id}">
                ${multi ? (count ? `✓ (${count}) +` : '+ Add') : 'Escolher'}
              </button>
            </div>
          </div>
          ${isOpen ? renderInlinePreview(ex) : ''}
        </div>
      `;
    }).join('') : '<p class="empty">Nenhum exercício encontrado com esses filtros.</p>';

    if (previewExId && window.RitmoAnimations) {
      window.RitmoAnimations.bindAnimationControls(box);
    }

    box.querySelectorAll('[data-preview-id]').forEach(b => {
      b.onclick = () => {
        const id = +b.dataset.previewId;
        previewExId = previewExId === id ? null : id;
        updateResults();
      };
    });

    box.querySelectorAll('[data-pick-id]').forEach(b => {
      b.onclick = () => {
        const item = allExercises.find(x => x.id === +b.dataset.pickId);
        if (!item) return;
        if (!multi) {
          onSelect(item);
          return;
        }
        picked.push(item);
        updateDoneBtn();
        updateResults();
      };
    });
  }

  updateChips();
  updateDoneBtn();
  updateResults();

  const searchInp = $('#picker-search');
  searchInp.oninput = () => {
    searchTerm = searchInp.value;
    updateResults();
  };

  $('#btn-cancel-picker').onclick = () => onSelect(null);
  const doneBtn = $('#btn-done-picker');
  if (doneBtn) doneBtn.onclick = () => onSelect(picked);
}

// ---------------------------------------------------------------------------
// VIEW 3: Treino em Execução (#treino)
// ---------------------------------------------------------------------------
async function workoutView() {
  const active = await api('workouts/active');
  activeWorkout = active;

  if (!active) {
    const routines = await api('routines');
    main.innerHTML = heading('Execução de Treino', 'Comece um treino livre agora ou escolha uma rotina.') + `
      <section class="hero" style="margin-top:0;">
        <div>
          <span class="eyebrow">⚡ Sem rotina definida</span>
          <h2>Iniciar Treino Livre</h2>
          <p>Comece imediatamente e vá adicionando exercícios e séries durante o treino.</p>
        </div>
        <button type="button" id="btn-start-free-workout">Iniciar Treino Livre →</button>
      </section>

      ${routines.length ? `
        <h2 style="margin:24px 0 12px;">Ou escolha uma rotina</h2>
        <div class="grid">
          ${routines.map(r => `
            <div class="card">
              <div class="row">
                <h3>${esc(r.name)}</h3>
                <span class="badge">${esc(r.target_muscle_groups ? r.target_muscle_groups.split(',').map(m => MUSCLE_LABELS[m] || m).join(', ') : 'Geral')}</span>
              </div>
              <ol class="routine-list">
                ${r.items.map(it => `<li>${esc(it.name)} <small>· ${it.sets} × ${it.reps} · ${it.rest}s</small></li>`).join('')}
              </ol>
              <button data-start-workout="${r.id}">Iniciar Treino →</button>
            </div>
          `).join('')}
        </div>
      ` : `
        <section class="card" style="text-align:center;padding:28px 20px;">
          <p class="muted">Você ainda não possui rotinas salvas. Pode usar o Treino Livre acima ou criar uma ficha.</p>
          <a class="button secondary" href="#rotinas">Ir para Rotinas →</a>
        </section>
      `}
    `;

    $('#btn-start-free-workout').onclick = async () => {
      const btn = $('#btn-start-free-workout');
      btn.disabled = true;
      try {
        activeWorkout = await api('workouts', 'POST', { name: 'Treino Livre' });
        workoutView();
      } catch (err) {
        notify(err.message, 'danger');
        btn.disabled = false;
      }
    };

    document.querySelectorAll('[data-start-workout]').forEach(b => {
      b.onclick = async () => {
        try {
          activeWorkout = await api('workouts', 'POST', { routine_id: +b.dataset.startWorkout });
          workoutView();
        } catch (err) {
          notify(err.message, 'danger');
        }
      };
    });
    return;
  }

  const [catalog] = await Promise.all([api('exercises')]);
  const exById = new Map(catalog.map(e => [e.id, e]));
  const w = active;
  main.innerHTML = heading('Treino Ativo: ' + w.routine_name, 'Foque na série em destaque. Marque cada série concluída.') + `
    <div id="save-error-banner" class="save-error-banner" role="alert" hidden></div>

    <div class="workout-progress-wrap">
      <div class="row" style="margin-bottom:6px;">
        <span class="muted" id="workout-progress-label" style="font-size:13px;font-weight:700;">0 / 0 séries concluídas</span>
        <span class="muted" id="workout-progress-pct" style="font-size:13px;color:var(--lime);font-weight:800;">0%</span>
      </div>
      <div class="workout-progress-track"><div id="workout-progress-bar" class="workout-progress-bar" style="width:0%"></div></div>
    </div>

    <div class="row" style="margin-bottom:16px;">
      <span class="muted" id="save-state" role="status">Iniciado às ${new Date(w.started_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>
      <div class="actions">
        <button type="button" class="secondary compact" id="btn-workout-add-ex">+ Exercício</button>
        <button class="danger compact" id="btn-discard-workout">Descartar</button>
        <button id="finish" style="font-size:15px;padding:12px 22px;">Finalizar Treino ✓</button>
      </div>
    </div>

    <div id="workout-items-container">
      ${w.items.length ? w.items.map((it, itemIdx) => `
        <div class="card" data-workout-item="${it.id}">
          <div class="row">
            <h3>${it.position + 1}. ${esc(it.name)}</h3>
            <div class="actions">
              <button type="button" class="secondary compact" data-workout-guide="${itemIdx}">Execução</button>
              <button type="button" class="secondary compact" data-rest-timer="${it.rest}">Descanso (${it.rest}s)</button>
              <button type="button" class="danger compact" data-remove-workout-item="${it.id}" title="Remover exercício do treino">✕</button>
            </div>
          </div>
          
          <div class="set-row set-head">
            <span>Série</span>
            <span>Reps</span>
            <span>Carga (kg)</span>
            <span>Status</span>
          </div>

          ${it.sets.map((s, setIdx) => `
            <div class="set-row ${s.done ? 'is-done' : ''}" data-set-row data-item="${itemIdx}" data-set="${setIdx}" data-set-id="${s.id}">
              <div class="set-idx-col">
                <strong>#${s.position + 1}</strong>
                <span class="set-status-pill" data-set-pill>${s.done ? '✓ Feita' : 'Pendente'}</span>
              </div>
              <div class="stepper-box">
                <button type="button" class="stepper-btn" data-step-field="reps" data-step-delta="-1" data-item="${itemIdx}" data-set="${setIdx}" aria-label="Diminuir repetições">−</button>
                <input type="number" inputmode="numeric" min="0" max="1000" value="${s.reps}" data-set-field="reps" data-item="${itemIdx}" data-set="${setIdx}" aria-label="Repetições da série ${s.position + 1}">
                <button type="button" class="stepper-btn" data-step-field="reps" data-step-delta="1" data-item="${itemIdx}" data-set="${setIdx}" aria-label="Aumentar repetições">+</button>
              </div>
              <div class="stepper-box">
                <button type="button" class="stepper-btn" data-step-field="load" data-step-delta="-2.5" data-item="${itemIdx}" data-set="${setIdx}" aria-label="Diminuir carga em 2,5 kg">−</button>
                <input type="number" inputmode="decimal" step="0.5" min="0" max="9999" value="${s.load}" data-set-field="load" data-item="${itemIdx}" data-set="${setIdx}" aria-label="Carga da série ${s.position + 1}">
                <button type="button" class="stepper-btn" data-step-field="load" data-step-delta="2.5" data-item="${itemIdx}" data-set="${setIdx}" aria-label="Aumentar carga em 2,5 kg">+</button>
              </div>
              <label class="set-check-wrap" aria-label="Marcar série ${s.position + 1} como concluída">
                <input type="checkbox" ${s.done ? 'checked' : ''} data-set-field="done" data-item="${itemIdx}" data-set="${setIdx}">
              </label>
            </div>
          `).join('')}

          <div class="actions" style="margin-top:10px;">
            <button type="button" class="secondary compact" data-add-set="${it.id}">+ Adicionar série</button>
          </div>

          <input placeholder="Observações deste exercício (opcional)..." value="${esc(it.notes || '')}" data-item-notes="${itemIdx}" style="margin-top:10px;font-size:13px;">
        </div>
      `).join('') : `
        <section class="card" style="text-align:center;padding:32px 18px;">
          <h3>Seu Treino Livre começou!</h3>
          <p class="muted">Adicione os exercícios que vai fazer agora (você pode ver o mapa muscular e a execução antes de escolher).</p>
          <button type="button" id="btn-workout-add-ex-empty" style="margin-top:8px;">+ Adicionar Exercícios</button>
        </section>
      `}
    </div>

    ${w.items.length ? `
      <div style="margin:14px 0;">
        <button type="button" class="secondary" id="btn-workout-add-ex-bottom" style="width:100%;">+ Adicionar mais exercícios ao treino</button>
      </div>
    ` : ''}

    <section class="card" style="margin-top:20px;">
      <label for="workout-general-notes">Anotações Gerais da Sessão:</label>
      <textarea id="workout-general-notes" placeholder="Como foi o treino, energia, sensações...">${esc(w.notes || '')}</textarea>
    </section>
  `;

  function openAddWorkoutExercises() {
    openExerciseSelector(catalog, async pickedList => {
      if (pickedList && pickedList.length) {
        try {
          if (w.items.length) await saveNow(false).catch(() => {});
          for (const ex of pickedList) {
            activeWorkout = await api(`workouts/${w.id}/items`, 'POST', {
              exercise_id: ex.id,
              sets: 3,
              reps: 10,
              rest: 90
            });
          }
          dialog.close();
          workoutView();
          notify(`${pickedList.length} exercício(s) adicionado(s) ao treino!`, 'success');
          return;
        } catch (err) {
          notify(err.message, 'danger');
        }
      }
      dialog.close();
    }, { multi: true, title: 'Adicionar Exercícios ao Treino', doneLabel: 'Adicionar ao treino' });
    dialog.showModal();
  }

  ['#btn-workout-add-ex', '#btn-workout-add-ex-empty', '#btn-workout-add-ex-bottom'].forEach(sel => {
    const el = $(sel);
    if (el) el.onclick = openAddWorkoutExercises;
  });

  document.querySelectorAll('[data-add-set]').forEach(b => {
    b.onclick = async () => {
      b.disabled = true;
      try {
        await saveNow(false).catch(() => {});
        activeWorkout = await api(`workouts/${w.id}/items/${b.dataset.addSet}/sets`, 'POST', {});
        workoutView();
      } catch (err) {
        notify(err.message, 'danger');
        b.disabled = false;
      }
    };
  });

  document.querySelectorAll('[data-remove-workout-item]').forEach(b => {
    b.onclick = async () => {
      if (!await confirmAction('Remover este exercício do treino ativo?')) return;
      try {
        await saveNow(false).catch(() => {});
        activeWorkout = await api(`workouts/${w.id}/items/${b.dataset.removeWorkoutItem}`, 'DELETE');
        workoutView();
        notify('Exercício removido do treino.');
      } catch (err) {
        notify(err.message, 'danger');
      }
    };
  });

  function updateSetVisualStates() {
    let foundNext = false;
    let totalSets = 0;
    let doneSets = 0;
    document.querySelectorAll('[data-set-row]').forEach(row => {
      const itIdx = +row.dataset.item;
      const stIdx = +row.dataset.set;
      const done = Boolean(w.items[itIdx]?.sets[stIdx]?.done);
      totalSets++;
      if (done) doneSets++;
      const isNext = !done && !foundNext;
      if (isNext) foundNext = true;
      row.classList.toggle('is-done', done);
      row.classList.toggle('is-next', isNext);
      const pill = row.querySelector('[data-set-pill]');
      if (pill) {
        pill.textContent = done ? '✓ Feita' : isNext ? 'Próxima' : 'Pendente';
      }
    });
    const pct = totalSets ? Math.round((doneSets / totalSets) * 100) : 0;
    const bar = $('#workout-progress-bar');
    const lbl = $('#workout-progress-label');
    const pctEl = $('#workout-progress-pct');
    if (bar) bar.style.width = `${pct}%`;
    if (lbl) lbl.textContent = `${doneSets} de ${totalSets} séries concluídas`;
    if (pctEl) pctEl.textContent = `${pct}%`;
  }
  updateSetVisualStates();

  document.querySelectorAll('[data-step-field]').forEach(btn => {
    btn.onclick = () => {
      const itIdx = +btn.dataset.item;
      const stIdx = +btn.dataset.set;
      const field = btn.dataset.stepField;
      const delta = parseFloat(btn.dataset.stepDelta);
      const inp = document.querySelector(`input[data-set-field="${field}"][data-item="${itIdx}"][data-set="${stIdx}"]`);
      if (!inp) return;
      const cur = parseFloat(inp.value) || 0;
      const next = Math.max(0, Number((cur + delta).toFixed(1)));
      inp.value = next;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    };
  });

  document.querySelectorAll('[data-workout-guide]').forEach(b => {
    b.onclick = () => {
      const it = w.items[+b.dataset.workoutGuide];
      const full = (it && it.exercise_id && exById.get(it.exercise_id)) || {
        name: it ? it.name : 'Exercício',
        muscle_group: 'outro',
        secondary_muscles: '',
        animation_key: 'cardio_stretch',
        instructions: ''
      };
      openExerciseGuide(full);
    };
  });

  document.querySelectorAll('[data-rest-timer]').forEach(b => {
    b.onclick = () => startTimer(+b.dataset.restTimer);
  });

  let savePromise = Promise.resolve();
  let saveDebounce = null;

  async function saveNow(finish = false) {
    clearTimeout(saveDebounce);
    const stateEl = $('#save-state');
    const errBanner = $('#save-error-banner');
    if (stateEl) {
      stateEl.textContent = 'Salvando alterações…';
      delete stateEl.dataset.kind;
    }
    const payload = {
      notes: w.notes,
      items: w.items,
      finish
    };
    savePromise = api(`workouts/${w.id}`, 'PUT', payload).then(updated => {
      if (errBanner) errBanner.hidden = true;
      if (stateEl) {
        stateEl.textContent = 'Salvo no servidor ✓';
        stateEl.dataset.kind = 'success';
      }
      return updated;
    }).catch(err => {
      const msg = err?.message || 'Não foi possível salvar no servidor.';
      if (errBanner) {
        errBanner.textContent = `⚠ Erro ao salvar: ${msg}`;
        errBanner.hidden = false;
      }
      if (stateEl) {
        stateEl.textContent = '⚠ Falha ao salvar';
        stateEl.dataset.kind = 'danger';
      }
      throw err;
    });
    return savePromise;
  }

  function triggerAutoSave() {
    clearTimeout(saveDebounce);
    saveDebounce = setTimeout(() => {
      saveNow(false).catch(() => {});
    }, 450);
  }

  document.querySelectorAll('[data-set-field]').forEach(input => {
    const handler = () => {
      const itIdx = +input.dataset.item;
      const stIdx = +input.dataset.set;
      const fld = input.dataset.setField;
      if (fld === 'done') {
        w.items[itIdx].sets[stIdx].done = input.checked;
        updateSetVisualStates();
        if (input.checked) {
          startTimer(w.items[itIdx].rest);
        }
      } else if (fld === 'reps') {
        w.items[itIdx].sets[stIdx].reps = Math.max(0, parseInt(input.value, 10) || 0);
      } else if (fld === 'load') {
        w.items[itIdx].sets[stIdx].load = Math.max(0, parseFloat(input.value) || 0);
      }
      triggerAutoSave();
    };
    input.onchange = handler;
    if (input.type !== 'checkbox') input.oninput = handler;
  });

  document.querySelectorAll('[data-item-notes]').forEach(inp => {
    inp.oninput = () => {
      w.items[+inp.dataset.itemNotes].notes = inp.value;
      triggerAutoSave();
    };
  });

  $('#workout-general-notes').oninput = e => {
    w.notes = e.target.value;
    triggerAutoSave();
  };

  $('#finish').onclick = async () => {
    if (!w.items.some(it => it.sets.some(s => s.done))) {
      notify('Marque pelo menos uma série como concluída antes de finalizar.', 'danger');
      return;
    }
    if (!await confirmAction('Deseja concluir e salvar este treino no histórico?')) return;
    try {
      await saveNow(true);
      activeWorkout = null;
      stopTimer();
      notify('Treino concluído com sucesso! Bom descanso.', 'success');
      location.hash = '#inicio';
    } catch (err) {
      notify(err.message, 'danger');
    }
  };

  $('#btn-discard-workout').onclick = async () => {
    if (!await confirmAction('Atenção: Descartar este treino apagará os dados desta sessão. Confirmar?')) return;
    try {
      clearTimeout(saveDebounce);
      await api(`workouts/${w.id}`, 'DELETE');
      activeWorkout = null;
      stopTimer();
      notify('Treino descartado.');
      location.hash = '#inicio';
    } catch (err) {
      notify(err.message, 'danger');
    }
  };
}

// ---------------------------------------------------------------------------
// VIEW 4: Biometria, Fotos e Evolução dos Exercícios (#biometria)
// ---------------------------------------------------------------------------
async function biometricsView() {
  const [metrics, photos, exercises] = await Promise.all([
    api('metrics/weight'),
    api('evolution/photos'),
    api('exercises')
  ]);

  let selectedExId = exercises.length ? exercises[0].id : null;
  let chartMetric = 'load'; // 'load' (carga máxima) | 'volume' (volume total)

  main.innerHTML = heading('Evolução Física & Treinos', 'Acompanhamento de peso corporal, fotos de progresso e evolução de cargas nos exercícios.') + `
    <div class="grid">
      <!-- Módulo 1: Peso Corporal -->
      <section class="card">
        <h2>Registro de Peso Corporal</h2>
        <form id="weight-form" style="margin-bottom:20px;">
          <div class="fields" style="grid-template-columns:1fr 1fr auto;">
            <div>
              <label for="weight-val">Peso (kg):</label>
              <input id="weight-val" type="number" step="0.1" min="20" max="500" required placeholder="Ex: 65.5">
            </div>
            <div>
              <label for="weight-date">Data:</label>
              <input id="weight-date" type="date" value="${localTodayStr()}" required>
            </div>
            <div style="display:flex;align-items:flex-end;">
              <button type="submit">Salvar</button>
            </div>
          </div>
          <input id="weight-notes" placeholder="Notas sobre a pesagem (opcional)..." style="margin-top:10px;font-size:13px;">
        </form>

        ${renderWeightSvg(metrics)}

        <h3 style="margin-top:24px;">Histórico de Medições</h3>
        ${metrics.length ? `
          <table class="exercise-table">
            <thead><tr><th>Data</th><th>Peso</th><th>Variação</th><th>Notas</th><th></th></tr></thead>
            <tbody>
              ${metrics.map(m => {
                const deltaStr = m.delta > 0 ? `+${m.delta.toFixed(2)} kg` : m.delta < 0 ? `${m.delta.toFixed(2)} kg` : '= 0.0 kg';
                const deltaClass = m.delta > 0 ? 'delta-pos' : m.delta < 0 ? 'delta-neg' : 'delta-zero';
                return `
                  <tr>
                    <td>${m.recorded_at.split('-').reverse().join('/')}</td>
                    <td><strong>${m.weight.toFixed(1)} kg</strong></td>
                    <td><span class="delta-badge ${deltaClass}">${deltaStr}</span></td>
                    <td class="muted"><small>${esc(m.notes || '—')}</small></td>
                    <td><button class="danger compact" data-del-weight="${m.id}">✕</button></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        ` : `<p class="empty">Nenhuma pesagem cadastrada. Registre seu primeiro peso acima.</p>`}
      </section>

      <!-- Módulo 2: Galeria de Fotos de Evolução -->
      <section class="card">
        <div class="row">
          <h2>Galeria de Fotos</h2>
          <button id="btn-upload-photo">+ Nova Foto</button>
        </div>
        <p class="muted"><small>Pipeline WebP automático: compressão local para 1080px (80% qualidade) para economia de espaço.</small></p>

        ${photos.length ? `
          <div class="photo-grid">
            ${photos.map(p => `
              <div class="photo-card">
                <span class="photo-angle-tag">${esc(p.angle)}</span>
                <img src="${esc(p.photo_path)}" alt="Foto de evolução (${esc(p.angle)})" loading="lazy" data-view-photo="${esc(p.photo_path)}" style="cursor:pointer;">
                <div class="photo-card-info">
                  <span class="muted">${p.taken_at.split('-').reverse().join('/')}</span>
                  <button class="photo-delete" data-del-photo="${p.id}" title="Excluir foto">✕</button>
                </div>
              </div>
            `).join('')}
          </div>
        ` : `<p class="empty">Nenhuma foto adicionada ainda. Adicione fotos para acompanhar sua transformação.</p>`}
      </section>
    </div>

    <!-- Módulo 3: Evolução dos Exercícios em Gráfico -->
    <section class="card" style="margin-top:20px;">
      <div class="row" style="margin-bottom:12px;">
        <div>
          <h2 style="margin-bottom:4px;">Evolução dos Exercícios</h2>
          <p class="muted" style="margin:0;"><small>Acompanhe a progressão de carga máxima e volume total por sessão concluída.</small></p>
        </div>
        <div class="actions">
          <button type="button" class="secondary compact" id="btn-evo-load">Carga Máx (kg)</button>
          <button type="button" class="secondary compact" id="btn-evo-vol">Volume Total (kg)</button>
        </div>
      </div>

      <label for="evo-ex-select">Escolha o Exercício:</label>
      <select id="evo-ex-select" style="margin-bottom:16px;">
        ${exercises.map(ex => `<option value="${ex.id}" ${ex.id === selectedExId ? 'selected' : ''}>${esc(ex.name)} (${MUSCLE_LABELS[ex.muscle_group] || ex.muscle_group})</option>`).join('')}
      </select>

      <div id="evo-exercise-chart-box"><p class="muted">Carregando gráfico…</p></div>
    </section>
  `;

  async function renderExerciseEvolutionChart() {
    const box = $('#evo-exercise-chart-box');
    const loadBtn = $('#btn-evo-load');
    const volBtn = $('#btn-evo-vol');
    if (loadBtn) loadBtn.classList.toggle('active-frame-btn', chartMetric === 'load');
    if (volBtn) volBtn.classList.toggle('active-frame-btn', chartMetric === 'volume');
    if (!box || !selectedExId) return;

    const ex = exercises.find(e => e.id === selectedExId);
    let records = [];
    try {
      records = await api(`history/${selectedExId}`);
    } catch {
      box.innerHTML = '<p class="empty">Não foi possível carregar o histórico deste exercício.</p>';
      return;
    }

    if (!records.length) {
      box.innerHTML = `<p class="empty">Nenhuma série concluída registrada para <strong>${esc(ex ? ex.name : '')}</strong> ainda. Finalize um treino com este exercício para ver o gráfico de evolução.</p>`;
      return;
    }

    // Agrupa por data de sessão: maior carga e volume total (sum reps * load)
    const byDate = {};
    records.forEach(r => {
      const d = r.date.slice(0, 10);
      if (!byDate[d]) byDate[d] = { maxLoad: 0, volume: 0, sets: 0 };
      byDate[d].maxLoad = Math.max(byDate[d].maxLoad, r.load);
      byDate[d].volume += r.reps * r.load;
      byDate[d].sets += 1;
    });

    const sessions = Object.entries(byDate).sort((a, b) => a[0].localeCompare(b[0]));
    const values = sessions.map(([, s]) => chartMetric === 'load' ? s.maxLoad : Math.round(s.volume));
    const maxVal = Math.max(1, ...values);
    const minVal = Math.min(...values);
    const prLoad = Math.max(...sessions.map(([, s]) => s.maxLoad));
    const latestVal = values[values.length - 1];
    const firstVal = values[0];
    const delta = Number((latestVal - firstVal).toFixed(1));
    const unit = 'kg';

    const W = 640, H = 220, padL = 56, padR = 24, padT = 24, padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const span = (maxVal - minVal) || maxVal || 1;
    const baseMin = sessions.length > 1 ? Math.max(0, minVal - span * 0.15) : 0;
    const baseMax = maxVal + span * 0.1;
    const range = (baseMax - baseMin) || 1;

    const x = i => padL + (sessions.length === 1 ? plotW / 2 : (i * plotW) / (sessions.length - 1));
    const y = v => padT + plotH - ((v - baseMin) / range) * plotH;
    const fmtDate = d => d.split('-').reverse().join('/');

    const pts = sessions.map(([d], i) => ({ x: x(i), y: y(values[i]), val: values[i], date: fmtDate(d) }));
    const poly = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaPath = pts.length > 1
      ? `M ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts.map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L ')} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';

    const deltaStr = delta > 0 ? `+${delta} ${unit}` : delta < 0 ? `${delta} ${unit}` : `= 0 ${unit}`;
    const deltaClass = delta > 0 ? 'delta-pos' : delta < 0 ? 'delta-neg' : 'delta-zero';

    box.innerHTML = `
      <div class="stats" style="margin:0 0 16px;">
        <div class="stat"><span>Recorde (PR)</span><strong>${prLoad} kg</strong></div>
        <div class="stat"><span>${chartMetric === 'load' ? 'Última Carga Máx' : 'Último Volume'}</span><strong>${latestVal} ${unit}</strong></div>
        <div class="stat"><span>Evolução (${sessions.length} sessões)</span><strong><span class="delta-badge ${deltaClass}" style="font-size:15px;padding:6px 12px;">${deltaStr}</span></strong></div>
      </div>

      <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de evolução do exercício ${esc(ex ? ex.name : '')}">
        <defs>
          <linearGradient id="evoAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#FFD700" stop-opacity="0.32"/>
            <stop offset="100%" stop-color="#FFD700" stop-opacity="0.02"/>
          </linearGradient>
        </defs>
        <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke-dasharray="4"/>
        <line x1="${padL}" y1="${padT + plotH / 2}" x2="${W - padR}" y2="${padT + plotH / 2}" stroke-dasharray="4" opacity="0.5"/>
        <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}"/>
        <text x="6" y="${padT + 4}">${Math.round(baseMax)} ${unit}</text>
        <text x="6" y="${padT + plotH + 4}">${Math.round(baseMin)} ${unit}</text>
        ${areaPath ? `<path d="${areaPath}" fill="url(#evoAreaGrad)"/>` : ''}
        <polyline points="${poly}"/>
        ${pts.map(p => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5"><title>${p.date}: ${p.val} ${unit}</title></circle>`).join('')}
        <text x="${padL}" y="${H - 8}">${pts[0].date}</text>
        ${pts.length > 1 ? `<text x="${W - padR}" y="${H - 8}" text-anchor="end">${pts[pts.length - 1].date}</text>` : ''}
      </svg>

      <details style="margin-top:16px;">
        <summary style="cursor:pointer;font-weight:700;font-size:13px;color:var(--ink);">Histórico detalhado de séries (${rows.length})</summary>
        <div style="overflow-x:auto;margin-top:10px;">
          <table class="exercise-table">
            <thead><tr><th>Data</th><th>Repetições</th><th>Carga</th><th>Volume</th></tr></thead>
            <tbody>
              ${[...rows].reverse().slice(0, 60).map(r => `
                <tr>
                  <td>${fmtDate(r.date.slice(0, 10))}</td>
                  <td>${r.reps}</td>
                  <td>${r.load} kg</td>
                  <td>${Math.round(r.reps * r.load)} kg</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </details>
    `;
  }

  $('#evo-ex-select').onchange = e => {
    selectedExId = +e.target.value;
    renderExerciseEvolutionChart();
  };
  $('#btn-evo-load').onclick = () => {
    chartMetric = 'load';
    renderExerciseEvolutionChart();
  };
  $('#btn-evo-vol').onclick = () => {
    chartMetric = 'volume';
    renderExerciseEvolutionChart();
  };

  renderExerciseEvolutionChart();

  $('#weight-form').onsubmit = async e => {
    e.preventDefault();
    const weight = parseFloat($('#weight-val').value);
    const recorded_at = $('#weight-date').value;
    const notes = $('#weight-notes').value.trim();
    try {
      await api('metrics/weight', 'POST', { weight, recorded_at, notes });
      notify('Peso registrado com sucesso!', 'success');
      biometricsView();
    } catch (err) {
      notify(err.message, 'danger');
    }
  };

  document.querySelectorAll('[data-del-weight]').forEach(b => {
    b.onclick = async () => {
      if (!await confirmAction('Excluir este registro de peso?')) return;
      try {
        await api(`metrics/weight/${b.dataset.delWeight}`, 'DELETE');
        biometricsView();
        notify('Registro excluído.');
      } catch (err) {
        notify(err.message, 'danger');
      }
    };
  });

  $('#btn-upload-photo').onclick = () => openPhotoUploader();

  document.querySelectorAll('[data-view-photo]').forEach(img => {
    img.onclick = () => {
      dialogContent.innerHTML = `<div style="text-align:center;"><img src="${esc(img.dataset.viewPhoto)}" style="max-width:100%;max-height:75vh;border-radius:12px;"></div>`;
      dialog.showModal();
    };
  });

  document.querySelectorAll('[data-del-photo]').forEach(b => {
    b.onclick = async () => {
      if (!await confirmAction('Excluir esta foto da galeria?')) return;
      try {
        await api(`evolution/photos/${b.dataset.delPhoto}`, 'DELETE');
        biometricsView();
        notify('Foto removida.');
      } catch (err) {
        notify(err.message, 'danger');
      }
    };
  });
}

// Modal de Upload com Compressão Canvas WebP (PONTO 2)
function openPhotoUploader() {
  dialogContent.innerHTML = `
    <h2>Adicionar Foto de Evolução</h2>
    <form id="photo-upload-form">
      <label for="photo-file">Selecione ou Tire a Foto:</label>
      <input type="file" id="photo-file" accept="image/*" required>

      <label for="photo-angle">Ângulo da Foto:</label>
      <select id="photo-angle">
        <option value="frontal">Frontal</option>
        <option value="costas">Costas</option>
        <option value="lateral">Lateral</option>
        <option value="outro">Outro / Detalhe</option>
      </select>

      <label for="photo-date">Data da Foto:</label>
      <input type="date" id="photo-date" value="${localTodayStr()}" required>

      <div id="photo-preview-box" style="margin:16px 0;text-align:center;"></div>

      <div class="actions" style="margin-top:20px;">
        <button type="submit" id="btn-submit-photo">Comprimir e Enviar</button>
      </div>
    </form>
  `;

  let compressedBlob = null;
  const fileInput = $('#photo-file');
  const previewBox = $('#photo-preview-box');

  fileInput.onchange = () => {
    const file = fileInput.files[0];
    if (!file) return;

    previewBox.innerHTML = '<p class="muted">Comprimindo imagem localmente...</p>';

    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        const maxW = 1080;
        let w = img.width;
        let h = img.height;
        if (w > maxW) {
          h = Math.round(h * (maxW / w));
          w = maxW;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        canvas.toBlob(blob => {
          compressedBlob = blob;
          const url = URL.createObjectURL(blob);
          previewBox.innerHTML = `
            <img src="${url}" style="max-height:220px;border-radius:10px;display:inline-block;border:1px solid var(--line);">
            <p class="muted"><small>Tamanho final: ${(blob.size / 1024).toFixed(0)} KB (WebP)</small></p>
          `;
        }, 'image/webp', 0.8);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  };

  $('#photo-upload-form').onsubmit = async e => {
    e.preventDefault();
    if (!compressedBlob && !fileInput.files[0]) {
      notify('Selecione uma foto.', 'danger');
      return;
    }

    const submitBtn = $('#btn-submit-photo');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Enviando...';

    const formData = new FormData();
    const finalFile = compressedBlob || fileInput.files[0];
    formData.append('photo', finalFile, 'photo.webp');
    formData.append('angle', $('#photo-angle').value);
    formData.append('taken_at', $('#photo-date').value);
    formData.append('csrf_token', csrfToken);

    try {
      await api('evolution/photos', 'POST', formData, true);
      dialog.close();
      biometricsView();
      notify('Foto enviada e adicionada à galeria!', 'success');
    } catch (err) {
      notify(err.message, 'danger');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Comprimir e Enviar';
    }
  };

  dialog.showModal();
}

// ---------------------------------------------------------------------------
// VIEW 5: Catálogo de Exercícios com Mapa Muscular Fixo, Chips e Busca (#exercicios)
// ---------------------------------------------------------------------------
async function exercisesView() {
  const exercises = await api('exercises');
  let activeMuscle = 'todos';
  let searchTerm = '';

  main.innerHTML = heading('Catálogo Anatômico de Exercícios', 'Clique em qualquer músculo no corpo ou use os filtros para encontrar exercícios.') + `
    <div class="row" style="margin-bottom:14px;">
      <h2 id="catalog-count">Exercícios (${exercises.length})</h2>
      <button id="btn-new-exercise">+ Novo Exercício</button>
    </div>

    <div class="catalog-layout">
      <aside class="catalog-map-panel card">
        <div class="row" style="margin-bottom:8px;">
          <h3 style="margin:0;">Mapa Muscular</h3>
          <button type="button" class="secondary compact" id="btn-clear-muscle" hidden>Limpar filtro</button>
        </div>
        <div id="catalog-muscle-map"></div>
      </aside>

      <div class="catalog-list-panel">
        <!-- Filtro por Chips Anatômicos -->
        <div class="chips" id="catalog-chips"></div>

        <!-- Busca permitida nesta aba de catálogo (sem perda de foco) -->
        <input id="catalog-search" type="search" placeholder="Buscar por nome do exercício..." style="margin:12px 0 16px;">

        <div id="catalog-table-box"></div>
      </div>
    </div>
  `;

  function setMuscleFilter(muscle) {
    activeMuscle = (muscle === activeMuscle && muscle !== 'todos') ? 'todos' : muscle;
    updateMap();
    updateChips();
    updateTable();
  }

  function updateMap() {
    const mapBox = $('#catalog-muscle-map');
    const clearBtn = $('#btn-clear-muscle');
    if (clearBtn) clearBtn.hidden = activeMuscle === 'todos';
    if (!mapBox || !window.RitmoAnatomy) return;

    mapBox.innerHTML = window.RitmoAnatomy.renderMuscleMap(
      activeMuscle === 'todos' ? '' : activeMuscle,
      '',
      { interactive: true, hideLegend: true }
    );
    window.RitmoAnatomy.bindInteractiveMap(mapBox, group => setMuscleFilter(group));
  }

  function updateChips() {
    $('#catalog-chips').innerHTML = `
      <div class="chip ${activeMuscle === 'todos' ? 'active' : ''}" data-muscle-filter="todos">Todos</div>
      ${MUSCLE_ORDER.map(m => `
        <div class="chip ${activeMuscle === m ? 'active' : ''}" data-muscle-filter="${m}">${MUSCLE_LABELS[m]}</div>
      `).join('')}
    `;
    document.querySelectorAll('[data-muscle-filter]').forEach(c => {
      c.onclick = () => setMuscleFilter(c.dataset.muscleFilter);
    });
  }

  function updateTable() {
    const q = normalizeSearch(searchTerm);
    const filtered = exercises.filter(e => {
      const secList = (e.secondary_muscles || '').split(',').map(s => s.trim()).filter(Boolean);
      const matchM = (activeMuscle === 'todos') || (e.muscle_group === activeMuscle) || secList.includes(activeMuscle);
      const matchS = !q || normalizeSearch(e.name).includes(q);
      return matchM && matchS;
    });

    const filterLabel = activeMuscle === 'todos' ? '' : ` · ${MUSCLE_LABELS[activeMuscle] || activeMuscle}`;
    $('#catalog-count').textContent = `Exercícios (${filtered.length})${filterLabel}`;

    const box = $('#catalog-table-box');
    box.innerHTML = filtered.length ? `
      <table class="exercise-table">
        <thead><tr><th>Exercício</th><th>Músculos</th><th class="hide-mobile">Equipamento</th><th>Ações</th></tr></thead>
        <tbody>
          ${filtered.map(ex => {
            const isSecondaryMatch = activeMuscle !== 'todos' && ex.muscle_group !== activeMuscle;
            return `
            <tr>
              <td>
                <strong>${esc(ex.name)}</strong>
                ${ex.custom ? '<span class="badge" style="font-size:10px;margin-left:4px;">Seu</span>' : ''}
                ${ex.equipment ? `<div class="show-mobile muted"><small>${esc(ex.equipment)}</small></div>` : ''}
              </td>
              <td>
                <div class="muscle-badges-cell">
                  <span class="badge">${MUSCLE_LABELS[ex.muscle_group] || ex.muscle_group}</span>
                  ${isSecondaryMatch ? `<span class="muscle-tag secondary">Secundário</span>` : ''}
                </div>
              </td>
              <td class="hide-mobile muted"><small>${esc(ex.equipment || '—')}</small></td>
              <td>
                <div class="actions">
                  <button type="button" class="secondary compact" data-guide-ex="${ex.id}">Execução</button>
                  <button type="button" class="secondary compact" data-add-to-routine="${ex.id}" title="Adicionar a uma rotina">+ Rotina</button>
                  <button type="button" class="secondary compact" data-edit-ex="${ex.id}">Editar</button>
                  ${ex.custom ? `<button type="button" class="danger compact" data-del-ex="${ex.id}">✕</button>` : ''}
                </div>
              </td>
            </tr>
          `;
          }).join('')}
        </tbody>
      </table>
    ` : `<p class="empty">Nenhum exercício encontrado com esses filtros.</p>`;

    box.querySelectorAll('[data-guide-ex]').forEach(b => {
      b.onclick = () => {
        const ex = exercises.find(x => x.id === +b.dataset.guideEx);
        if (ex) openExerciseGuide(ex);
      };
    });

    box.querySelectorAll('[data-add-to-routine]').forEach(b => {
      b.onclick = async () => {
        const ex = exercises.find(x => x.id === +b.dataset.addToRoutine);
        if (!ex) return;
        const routines = await api('routines');
        dialogContent.innerHTML = `
          <span class="eyebrow">Adicionar rapidamente</span>
          <h2>${esc(ex.name)}</h2>
          ${routines.length ? `
            <p class="muted" style="margin-bottom:10px;">Escolha uma rotina para incluir este exercício (3×10 · 90s):</p>
            <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:16px;">
              ${routines.map(r => `
                <button type="button" class="secondary" style="justify-content:space-between;width:100%;" data-quick-push-rot="${r.id}">
                  <span>${esc(r.name)}</span>
                  <small class="muted">${r.items.length} exerc. · + Adicionar</small>
                </button>
              `).join('')}
            </div>
          ` : `<p class="muted">Você ainda não tem rotinas salvas.</p>`}
          <div class="actions">
            <button type="button" id="btn-quick-new-rot-from-ex">⚡ Criar nova rotina com este exercício</button>
          </div>
        `;
        dialogContent.querySelectorAll('[data-quick-push-rot]').forEach(rb => {
          rb.onclick = async () => {
            const r = routines.find(x => x.id === +rb.dataset.quickPushRot);
            if (!r) return;
            rb.disabled = true;
            const groups = new Set((r.target_muscle_groups || '').split(',').filter(Boolean));
            if (ex.muscle_group) groups.add(ex.muscle_group);
            try {
              await api(`routines/${r.id}`, 'PUT', {
                name: r.name,
                target_muscle_groups: [...groups].join(','),
                items: [
                  ...r.items.map(it => ({ exercise_id: it.exercise_id, sets: it.sets, reps: it.reps, rest: it.rest })),
                  { exercise_id: ex.id, sets: 3, reps: 10, rest: 90 }
                ]
              });
              dialog.close();
              notify(`"${ex.name}" adicionado em "${r.name}"!`, 'success');
            } catch (err) {
              notify(err.message, 'danger');
              rb.disabled = false;
            }
          };
        });
        $('#btn-quick-new-rot-from-ex').onclick = () => openQuickRoutineCreator(exercises, ex);
        dialog.showModal();
      };
    });

    box.querySelectorAll('[data-edit-ex]').forEach(b => {
      b.onclick = () => {
        const ex = exercises.find(x => x.id === +b.dataset.editEx);
        openExerciseEditor(ex);
      };
    });

    box.querySelectorAll('[data-del-ex]').forEach(b => {
      b.onclick = async () => {
        if (!await confirmAction('Excluir este exercício customizado?')) return;
        try {
          await api(`exercises/${b.dataset.delEx}`, 'DELETE');
          exercisesView();
          notify('Exercício excluído.');
        } catch (err) {
          notify(err.message, 'danger');
        }
      };
    });
  }

  $('#btn-clear-muscle').onclick = () => setMuscleFilter('todos');
  updateMap();
  updateChips();
  updateTable();

  const searchInp = $('#catalog-search');
  searchInp.oninput = () => {
    searchTerm = searchInp.value;
    updateTable();
  };

  $('#btn-new-exercise').onclick = () => openExerciseEditor();
}

function openExerciseEditor(existing = null) {
  let selectedSecondary = existing && existing.secondary_muscles
    ? existing.secondary_muscles.split(',').map(s => s.trim()).filter(Boolean)
    : [];
  const animLabels = (window.RitmoAnimations && window.RitmoAnimations.ANIMATION_LABELS) || {};
  const animKeys = Object.keys(animLabels);

  dialogContent.innerHTML = `
    <h2>${existing ? 'Editar Exercício' : 'Novo Exercício'}</h2>
    <form id="ex-form">
      <label for="ex-name">Nome do Exercício:</label>
      <input id="ex-name" required value="${existing ? esc(existing.name) : ''}" placeholder="Ex: Face pull na corda, Agachamento sumô...">

      <div class="actions" style="margin-top:8px;align-items:center;">
        <button type="button" class="ai-btn-header compact" id="btn-ex-autofill">✦ Preencher músculos e execução (IA)</button>
        <span class="muted" id="ex-autofill-hint" style="font-size:12px;">Não sabe o grupo ou animação? Digite o nome e clique aqui.</span>
      </div>

      <label for="ex-muscle">Grupo Muscular Principal:</label>
      <select id="ex-muscle">
        ${MUSCLE_ORDER.map(m => `
          <option value="${m}" ${existing && existing.muscle_group === m ? 'selected' : ''}>${MUSCLE_LABELS[m]}</option>
        `).join('')}
      </select>

      <label>Músculos Secundários (opcional):</label>
      <div class="chips" id="ex-sec-chips">
        ${MUSCLE_ORDER.filter(m => m !== 'outro').map(m => `
          <div class="chip ${selectedSecondary.includes(m) ? 'active' : ''}" data-sec-chip="${m}">${MUSCLE_LABELS[m]}</div>
        `).join('')}
      </div>

      <label for="ex-anim">Animação de Execução:</label>
      <select id="ex-anim">
        ${animKeys.map(k => `
          <option value="${k}" ${existing && existing.animation_key === k ? 'selected' : ''}>${esc(animLabels[k])}</option>
        `).join('')}
      </select>
      <small class="muted">Se o movimento não existir na lista, escolha "Sem animação" — o mapa muscular e as dicas de postura continuarão disponíveis.</small>

      <label for="ex-equip">Equipamento (opcional):</label>
      <input id="ex-equip" value="${existing ? esc(existing.equipment || '') : ''}" placeholder="Ex: Halteres, Barra, Máquina">

      <label for="ex-instr">Dicas de Postura / Execução (opcional):</label>
      <textarea id="ex-instr" placeholder="Ex: Mantenha a coluna neutra e controle a descida...">${existing ? esc(existing.instructions || '') : ''}</textarea>

      <div class="actions" style="margin-top:20px;">
        <button type="submit">Salvar Exercício</button>
      </div>
    </form>
  `;

  function syncSecondaryChipsUI() {
    dialogContent.querySelectorAll('[data-sec-chip]').forEach(c => {
      c.classList.toggle('active', selectedSecondary.includes(c.dataset.secChip));
    });
  }

  dialogContent.querySelectorAll('[data-sec-chip]').forEach(c => {
    c.onclick = () => {
      const m = c.dataset.secChip;
      if (selectedSecondary.includes(m)) {
        selectedSecondary = selectedSecondary.filter(x => x !== m);
      } else {
        selectedSecondary.push(m);
      }
      syncSecondaryChipsUI();
    };
  });

  $('#btn-ex-autofill').onclick = async () => {
    const name = $('#ex-name').value.trim();
    if (!name) {
      notify('Digite primeiro o nome do exercício.', 'danger');
      $('#ex-name').focus();
      return;
    }
    const btn = $('#btn-ex-autofill');
    const hint = $('#ex-autofill-hint');
    btn.disabled = true;
    btn.textContent = 'Analisando exercício…';
    try {
      const res = await api('ai/exercise-suggest', 'POST', { name });
      if (res.muscle_group) $('#ex-muscle').value = res.muscle_group;
      selectedSecondary = Array.isArray(res.secondary_muscles) ? res.secondary_muscles : [];
      syncSecondaryChipsUI();
      if (res.animation_key && animLabels[res.animation_key]) $('#ex-anim').value = res.animation_key;
      if (res.equipment) $('#ex-equip').value = res.equipment;
      if (res.instructions) $('#ex-instr').value = res.instructions;
      hint.textContent = (res.source === 'ai' || res.source === 'groq')
        ? 'Preenchido pela IA! Revise e salve.'
        : 'Preenchido pelo classificador local (offline). Revise e salve.';
      notify('Campos preenchidos automaticamente!', 'success');
    } catch (err) {
      notify(err.message, 'danger');
    } finally {
      btn.disabled = false;
      btn.textContent = '✦ Preencher músculos e execução (IA)';
    }
  };

  $('#ex-form').onsubmit = async e => {
    e.preventDefault();
    const payload = {
      name: $('#ex-name').value.trim(),
      muscle_group: $('#ex-muscle').value,
      secondary_muscles: selectedSecondary,
      animation_key: $('#ex-anim').value,
      equipment: $('#ex-equip').value.trim(),
      instructions: $('#ex-instr').value.trim()
    };
    try {
      if (existing) {
        await api(`exercises/${existing.id}`, 'PUT', payload);
      } else {
        await api('exercises', 'POST', payload);
      }
      dialog.close();
      exercisesView();
      notify('Exercício salvo com sucesso!', 'success');
    } catch (err) {
      notify(err.message, 'danger');
    }
  };

  dialog.showModal();
}

// ---------------------------------------------------------------------------
// VIEW 6: Histórico de Séries e Cargas (#historico) (PONTO 6)
// ---------------------------------------------------------------------------
async function historyView() {
  const exercises = await api('exercises');
  let selectedExerciseId = exercises.length ? exercises[0].id : null;

  async function loadHistoryFor(exId) {
    const histBox = $('#history-details-box');
    if (!exId) {
      histBox.innerHTML = '<p class="empty">Selecione um exercício acima.</p>';
      return;
    }
    const records = await api(`history/${exId}`);
    const ex = exercises.find(x => x.id === exId);

    if (!records.length) {
      histBox.innerHTML = `<div class="card"><p class="empty">Nenhuma série concluída registrada para <strong>${esc(ex ? ex.name : '')}</strong> ainda.</p></div>`;
      return;
    }

    // Maior carga por data para o gráfico SVG
    const byDate = {};
    records.forEach(r => {
      const d = r.date.slice(0, 10);
      byDate[d] = Math.max(byDate[d] ?? 0, r.load);
    });
    const points = Object.entries(byDate);
    const maxLoad = Math.max(1, ...points.map(p => p[1]));
    const x = i => 50 + (points.length === 1 ? 260 : (i * 500) / (points.length - 1));
    const y = v => 180 - (v * 135) / maxLoad;

    const fmtDate = dStr => dStr.slice(0, 10).split('-').reverse().join('/');

    histBox.innerHTML = `
      <div class="card">
        <h3>Progressão de Carga: ${esc(ex ? ex.name : '')}</h3>
        <p class="muted"><small>Maior carga registrada por sessão (kg).</small></p>
        <svg class="chart" viewBox="0 0 600 220" role="img" aria-label="Gráfico de progressão de carga">
          <line x1="50" y1="180" x2="560" y2="180"/>
          <line x1="50" y1="45" x2="560" y2="45"/>
          <text x="8" y="180">0 kg</text>
          <text x="8" y="45">${maxLoad} kg</text>
          <polyline points="${points.map((p, i) => `${x(i)},${y(p[1])}`).join(' ')}"/>
          ${points.map((p, i) => `<circle cx="${x(i)}" cy="${y(p[1])}" r="4.5"><title>${fmtDate(p[0])}: ${p[1]} kg</title></circle>`).join('')}
          <text x="50" y="208">${fmtDate(points[0][0])}</text>
          <text x="555" y="208" text-anchor="end">${fmtDate(points.at(-1)[0])}</text>
        </svg>

        <table class="exercise-table" style="margin-top:16px;">
          <thead><tr><th>Data</th><th>Carga</th><th>Repetições</th></tr></thead>
          <tbody>
            ${[...records].reverse().map(r => `
              <tr>
                <td>${fmtDate(r.date)}</td>
                <td><strong>${r.load} kg</strong></td>
                <td>${r.reps} reps</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  main.innerHTML = heading('Histórico de Cargas', 'Acompanhe a progressão detalhada por exercício.') + `
    <!-- PONTO 6: Busca permitida nesta aba de Histórico -->
    <div class="card">
      <label for="history-search">Buscar Exercício no Histórico:</label>
      <input id="history-search" type="search" placeholder="Digite para filtrar exercícios..." style="margin-bottom:10px;">
      <label for="history-ex-select">Exercício Selecionado:</label>
      <select id="history-ex-select"></select>
    </div>

    <div id="history-details-box"></div>
  `;

  const searchInp = $('#history-search');
  const sel = $('#history-ex-select');

  function populateSelect(filterText = '') {
    const q = normalizeSearch(filterText);
    const matches = exercises.filter(e => !q || normalizeSearch(e.name).includes(q) || normalizeSearch(MUSCLE_LABELS[e.muscle_group] || '').includes(q));
    sel.innerHTML = matches.length
      ? matches.map(e => `<option value="${e.id}" ${e.id === selectedExerciseId ? 'selected' : ''}>${esc(e.name)} (${MUSCLE_LABELS[e.muscle_group] || e.muscle_group})</option>`).join('')
      : '<option value="">Nenhum exercício encontrado</option>';
    if (matches.length && !matches.some(e => e.id === selectedExerciseId)) {
      selectedExerciseId = matches[0].id;
      sel.value = String(selectedExerciseId);
      loadHistoryFor(selectedExerciseId);
    } else if (!matches.length) {
      loadHistoryFor(null);
    }
  }

  searchInp.oninput = () => populateSelect(searchInp.value);
  sel.onchange = () => {
    selectedExerciseId = +sel.value;
    loadHistoryFor(selectedExerciseId);
  };

  populateSelect('');
  if (selectedExerciseId) loadHistoryFor(selectedExerciseId);
}

// ---------------------------------------------------------------------------
// Router Principal (SPA)
// ---------------------------------------------------------------------------
function router() {
  const hash = location.hash || '#inicio';
  document.querySelectorAll('nav a').forEach(a => {
    const isActive = a.getAttribute('href') === hash;
    a.classList.toggle('active', isActive);
    if (isActive) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });

  if (hash === '#rotinas') {
    routinesView();
  } else if (hash === '#treino') {
    workoutView();
  } else if (hash === '#biometria') {
    biometricsView();
  } else if (hash === '#exercicios') {
    exercisesView();
  } else if (hash === '#historico') {
    location.hash = '#biometria';
    return;
  } else {
    dashboardView();
  }
}

// ---------------------------------------------------------------------------
// MODAL: Guia de Execução (Mapa Muscular + Animação + Dicas Posturais)
// ---------------------------------------------------------------------------
function openExerciseGuide(ex) {
  const muscleHtml = window.RitmoAnatomy
    ? window.RitmoAnatomy.renderMuscleMap(ex.muscle_group, ex.secondary_muscles || '')
    : '';
  const animHtml = window.RitmoAnimations
    ? window.RitmoAnimations.renderExerciseAnimation(ex.animation_key || 'cardio_stretch', ex.name)
    : '';

  dialogContent.innerHTML = `
    <span class="eyebrow">Guia de Execução &amp; Anatomia</span>
    <h2>${esc(ex.name)}</h2>
    ${ex.equipment ? `<p class="muted" style="margin-top:-10px;"><small>Equipamento: ${esc(ex.equipment)}</small></p>` : ''}
    <div class="guide-grid">
      <div>
        <h3 style="font-size:14px;color:var(--lime);">Mapa Muscular</h3>
        ${muscleHtml}
      </div>
      <div>
        <h3 style="font-size:14px;color:var(--lime);">Animação do Movimento</h3>
        ${animHtml}
        ${ex.instructions ? `
          <div class="card" style="padding:14px;margin-top:10px;">
            <span class="eyebrow">Execução Correta</span>
            <p style="margin:6px 0 0;font-size:13px;">${esc(ex.instructions)}</p>
          </div>
        ` : ''}
      </div>
    </div>
  `;

  if (window.RitmoAnimations) {
    window.RitmoAnimations.bindAnimationControls(dialogContent);
  }
  dialog.showModal();
}

// ---------------------------------------------------------------------------
// POP-UP FLUTUANTE: Rascunhos Persistentes (armazenados até exclusão manual)
// ---------------------------------------------------------------------------
function initDraftsWidget() {
  const fab = $('#drafts-fab');
  const popup = $('#drafts-popup');
  const closeBtn = $('#drafts-close');
  const listEl = $('#drafts-list');
  const metaEl = $('#drafts-meta');
  const form = $('#drafts-form');
  const titleInp = $('#drafts-title');
  const tagSel = $('#drafts-tag');
  const contentInp = $('#drafts-content');
  const saveBtn = $('#drafts-save');
  const cancelEditBtn = $('#drafts-cancel-edit');
  if (!fab || !popup || !listEl || !form) return;

  let drafts = [];
  let editingId = null;

  const TAG_LABELS = { treino: 'Treino', carga: 'Carga', geral: 'Geral' };

  function resetForm() {
    editingId = null;
    titleInp.value = '';
    contentInp.value = '';
    tagSel.value = 'treino';
    saveBtn.textContent = 'Salvar rascunho';
    cancelEditBtn.hidden = true;
  }

  function renderDrafts() {
    if (metaEl) {
      metaEl.textContent = drafts.length
        ? `${drafts.length} salvo${drafts.length === 1 ? '' : 's'} · ficam até você excluir`
        : 'Salvos até você excluir';
    }
    if (!drafts.length) {
      listEl.innerHTML = `<p class="empty" style="margin:8px 0;">Nenhum rascunho salvo ainda. Anote ideias de treino, cargas ou lembretes abaixo.</p>`;
      return;
    }
    listEl.innerHTML = drafts.map(d => {
      const dt = d.updated_at ? new Date(d.updated_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
      return `
        <article class="draft-item">
          <div class="row" style="gap:8px;align-items:flex-start;">
            <div style="min-width:0;">
              ${d.title ? `<strong style="display:block;font-size:14px;">${esc(d.title)}</strong>` : ''}
              <span class="badge" style="font-size:10px;padding:2px 7px;margin-top:2px;">${esc(TAG_LABELS[d.tag] || d.tag || 'Geral')}</span>
              ${dt ? `<small class="muted" style="margin-left:6px;">${esc(dt)}</small>` : ''}
            </div>
            <div class="actions" style="gap:6px;flex-shrink:0;">
              <button type="button" class="secondary compact" data-draft-edit="${d.id}" style="min-height:32px;padding:4px 8px;">Editar</button>
              <button type="button" class="danger compact" data-draft-del="${d.id}" style="min-height:32px;padding:4px 8px;">Excluir</button>
            </div>
          </div>
          ${d.content ? `<p class="draft-body">${esc(d.content)}</p>` : ''}
        </article>
      `;
    }).join('');

    listEl.querySelectorAll('[data-draft-edit]').forEach(btn => {
      btn.onclick = () => {
        const dr = drafts.find(x => x.id === +btn.dataset.draftEdit);
        if (!dr) return;
        editingId = dr.id;
        titleInp.value = dr.title || '';
        tagSel.value = dr.tag || 'treino';
        contentInp.value = dr.content || '';
        saveBtn.textContent = 'Atualizar rascunho';
        cancelEditBtn.hidden = false;
        contentInp.focus();
      };
    });

    listEl.querySelectorAll('[data-draft-del]').forEach(btn => {
      btn.onclick = async () => {
        if (!await confirmAction('Excluir este rascunho permanentemente?')) return;
        try {
          await api(`drafts/${btn.dataset.draftDel}`, 'DELETE');
          if (editingId === +btn.dataset.draftDel) resetForm();
          await loadDrafts();
          notify('Rascunho excluído.');
        } catch (err) {
          notify(err.message, 'danger');
        }
      };
    });
  }

  async function loadDrafts() {
    try {
      drafts = await api('drafts');
    } catch {
      drafts = [];
    }
    renderDrafts();
  }

  function toggleDrafts(forceState) {
    const willOpen = typeof forceState === 'boolean' ? forceState : popup.hidden;
    popup.hidden = !willOpen;
    fab.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      const aiPopup = $('#ai-chat-popup');
      if (aiPopup && !aiPopup.hidden) aiPopup.hidden = true;
      loadDrafts();
      setTimeout(() => contentInp.focus(), 50);
    }
  }

  fab.onclick = () => toggleDrafts();
  closeBtn.onclick = () => toggleDrafts(false);
  cancelEditBtn.onclick = () => resetForm();

  form.onsubmit = async e => {
    e.preventDefault();
    const payload = {
      title: titleInp.value.trim(),
      tag: tagSel.value,
      content: contentInp.value.trim()
    };
    if (!payload.title && !payload.content) return;
    saveBtn.disabled = true;
    try {
      if (editingId) {
        await api(`drafts/${editingId}`, 'PUT', payload);
        notify('Rascunho atualizado!', 'success');
      } else {
        await api('drafts', 'POST', payload);
        notify('Rascunho salvo!', 'success');
      }
      resetForm();
      await loadDrafts();
    } catch (err) {
      notify(err.message, 'danger');
    } finally {
      saveBtn.disabled = false;
    }
  };
}

// ---------------------------------------------------------------------------
// CHAT POP-UP FLUTUANTE: Assistente IA (API OpenAI-compatível configurável)
// ---------------------------------------------------------------------------
const AI_CHAT_STORAGE_KEY = 'ritmo.ai.chat.v1';

function initAIChatWidget() {
  const fab = $('#ai-fab');
  const popup = $('#ai-chat-popup');
  const closeBtn = $('#ai-chat-close');
  const clearBtn = $('#ai-chat-clear');
  const keyBtn = $('#ai-chat-key');
  const metaEl = $('#ai-chat-meta');
  const msgBox = $('#ai-chat-messages');
  const form = $('#ai-chat-form');
  const input = $('#ai-chat-input');
  const sendBtn = $('#ai-chat-send');
  if (!fab || !popup || !msgBox || !form) return;

  if (keyBtn && window.RitmoLocalAPI && window.RitmoLocalAPI.enabled) {
    keyBtn.hidden = false;
    keyBtn.onclick = () => {
      const cur = window.RitmoLocalAPI.getAIConfig();
      dialogContent.innerHTML = `
        <span class="eyebrow">Configuração Local</span>
        <h2>Configurar API de IA</h2>
        <p class="muted"><small>Compatível com qualquer provedor padrão OpenAI (<code>/v1/chat/completions</code>). Os dados ficam salvos apenas neste aparelho.</small></p>
        <form id="ai-config-form">
          <label for="ai-cfg-url">URL da API (endpoint de chat):</label>
          <input id="ai-cfg-url" type="url" value="${esc(cur.apiUrl)}" placeholder="https://.../v1/chat/completions" required>

          <label for="ai-cfg-model">Modelo:</label>
          <input id="ai-cfg-model" type="text" value="${esc(cur.model)}" placeholder="ex.: openai/gpt-oss-120b, gpt-4o-mini..." required>

          <label for="ai-cfg-key">Chave da API (API Key):</label>
          <input id="ai-cfg-key" type="password" value="${esc(cur.apiKey)}" placeholder="Cole sua chave da API..." autocomplete="off">

          <div class="actions" style="margin-top:16px;">
            <button type="submit">Salvar configuração</button>
            <button type="button" class="danger compact" id="btn-remove-ai-key">Remover chave</button>
          </div>
        </form>
      `;
      $('#ai-config-form').onsubmit = e => {
        e.preventDefault();
        const saved = window.RitmoLocalAPI.setAIConfig({
          apiUrl: $('#ai-cfg-url').value,
          model: $('#ai-cfg-model').value,
          apiKey: $('#ai-cfg-key').value
        });
        dialog.close();
        refreshStatus();
        notify(saved.apiKey ? 'Configuração da IA salva no aparelho!' : 'Chave removida.', 'success');
      };
      $('#btn-remove-ai-key').onclick = () => {
        window.RitmoLocalAPI.setAIConfig({ apiKey: '' });
        dialog.close();
        refreshStatus();
        notify('Chave da IA removida.');
      };
      dialog.showModal();
    };
  }

  let aiStatus = { configured: false, model: '' };
  let messages = [];
  let busy = false;

  try {
    const saved = JSON.parse(localStorage.getItem(AI_CHAT_STORAGE_KEY) || '[]');
    if (Array.isArray(saved)) messages = saved.slice(-40);
  } catch {
    messages = [];
  }

  function saveHistory() {
    try {
      localStorage.setItem(AI_CHAT_STORAGE_KEY, JSON.stringify(messages.slice(-40)));
    } catch {}
  }

  function timeNow() {
    return new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }

  function renderPlanHtml(plan, msgIdx, state) {
    if (!plan) return '';
    const hasStart = Boolean(plan.start_workout && (plan.start_workout.routine_id || plan.start_workout.routine_name));
    const total =
      (plan.create_exercises?.length || 0) +
      (plan.update_exercises?.length || 0) +
      (plan.create_routines?.length || 0) +
      (plan.update_routines?.length || 0) +
      (hasStart ? 1 : 0);
    if (!total) return '';

    return `
      <div class="ai-plan-box">
        ${plan.create_exercises?.length ? `
          <div class="ai-plan-section" style="margin-top:0;padding-top:0;border-top:0;">
            <h4>+ Novos Exercícios (${plan.create_exercises.length})</h4>
            ${plan.create_exercises.map(e => `
              <div class="ai-plan-item">
                <strong>${esc(e.name)}</strong>
                <span class="badge" style="margin-left:4px;font-size:10px;">${MUSCLE_LABELS[e.muscle_group] || e.muscle_group}</span>
                ${e.instructions ? `<div class="muted"><small>${esc(e.instructions)}</small></div>` : ''}
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${plan.update_exercises?.length ? `
          <div class="ai-plan-section">
            <h4>✎ Editar Exercícios (${plan.update_exercises.length})</h4>
            ${plan.update_exercises.map(e => `
              <div class="ai-plan-item">
                <strong>#${e.id}${e.name ? ' → ' + esc(e.name) : ''}</strong>
                ${e.muscle_group ? `<span class="badge" style="margin-left:4px;font-size:10px;">${MUSCLE_LABELS[e.muscle_group] || e.muscle_group}</span>` : ''}
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${plan.create_routines?.length ? `
          <div class="ai-plan-section">
            <h4>+ Novas Rotinas (${plan.create_routines.length})</h4>
            ${plan.create_routines.map(r => `
              <div class="ai-plan-item">
                <strong>${esc(r.name)}</strong>
                <ul style="margin:4px 0 0;padding-left:16px;">
                  ${r.items.map(it => `<li>${esc(it.exercise_name || ('#' + it.exercise_id))} — ${it.sets}×${it.reps} (${it.rest}s)</li>`).join('')}
                </ul>
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${plan.update_routines?.length ? `
          <div class="ai-plan-section">
            <h4>✎ Editar Rotinas (${plan.update_routines.length})</h4>
            ${plan.update_routines.map(r => `
              <div class="ai-plan-item">
                <strong>#${r.id}${r.name ? ' → ' + esc(r.name) : ''}</strong>
                ${r.items?.length ? `
                  <ul style="margin:4px 0 0;padding-left:16px;">
                    ${r.items.map(it => `<li>${esc(it.exercise_name || ('#' + it.exercise_id))} — ${it.sets}×${it.reps} (${it.rest}s)</li>`).join('')}
                  </ul>
                ` : ''}
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${hasStart ? `
          <div class="ai-plan-section">
            <h4>▶ Iniciar Treino</h4>
            <div class="ai-plan-item">
              <strong>${esc(plan.start_workout.routine_name || ('Rotina #' + plan.start_workout.routine_id))}</strong>
            </div>
          </div>
        ` : ''}

        <div class="actions" style="margin-top:10px;">
          ${state === 'applied'
            ? `<span class="delta-badge delta-pos">✓ Aplicado no Ritmo</span>`
            : state === 'discarded'
              ? `<span class="muted"><small>Proposta descartada</small></span>`
              : `
                <button type="button" class="compact" data-chat-apply="${msgIdx}">${hasStart ? 'Aplicar e Iniciar ▶' : 'Aplicar no Ritmo ✓'}</button>
                <button type="button" class="secondary compact" data-chat-discard="${msgIdx}">Descartar</button>
              `
          }
        </div>
      </div>
    `;
  }

  function renderMessages() {
    if (!messages.length) {
      msgBox.innerHTML = `
        <div class="ai-msg assistant">
          <strong>Olá! Sou o assistente do Ritmo.</strong>
          <p style="margin:6px 0 8px;">Posso criar, editar ou iniciar seus treinos e exercícios. Experimente:</p>
          <div class="chips" style="margin:0;">
            <div class="chip" data-chat-preset="Crie uma rotina de Peito e Tríceps com 4 exercícios, 3 séries de 10 repetições e 90s de descanso.">Criar rotina Peito/Tríceps</div>
            <div class="chip" data-chat-preset="Crie um treino rápido de Pernas com 4 exercícios e já inicie esse treino para mim.">Criar e iniciar treino</div>
            <div class="chip" data-chat-preset="Crie uma divisão completa A/B (Superior e Inferior) usando os exercícios do catálogo.">Divisão A/B completa</div>
          </div>
        </div>
      `;
      msgBox.querySelectorAll('[data-chat-preset]').forEach(c => {
        c.onclick = () => {
          input.value = c.dataset.chatPreset;
          input.focus();
        };
      });
      return;
    }

    msgBox.innerHTML = messages.map((m, idx) => `
      <div class="ai-msg ${m.role}">
        <div>${esc(m.text)}</div>
        ${m.plan ? renderPlanHtml(m.plan, idx, m.planState || 'pending') : ''}
        <span class="ai-msg-time">${esc(m.time || '')}</span>
      </div>
    `).join('') + (busy ? `<div class="ai-msg assistant"><span class="muted">Consultando assistente de IA…</span></div>` : '');

    msgBox.scrollTop = msgBox.scrollHeight;

    msgBox.querySelectorAll('[data-chat-apply]').forEach(btn => {
      btn.onclick = async () => {
        const idx = +btn.dataset.chatApply;
        const msg = messages[idx];
        if (!msg || !msg.plan) return;
        btn.disabled = true;
        btn.textContent = 'Aplicando…';
        try {
          const res = await api('ai/apply', 'POST', msg.plan);
          const count =
            (res.created_exercises?.length || 0) +
            (res.updated_exercises?.length || 0) +
            (res.created_routines?.length || 0) +
            (res.updated_routines?.length || 0);
          msg.planState = 'applied';
          saveHistory();
          renderMessages();
          if (res.started_workout) {
            activeWorkout = res.started_workout;
            toggleChat(false);
            location.hash = '#treino';
            notify(`Treino "${res.started_workout.routine_name}" iniciado!`, 'success');
          } else {
            router();
            if (res.start_warning) notify(res.start_warning, 'danger');
            else notify(`IA aplicou ${count} alteração(ões) com sucesso!`, 'success');
          }
        } catch (err) {
          notify(err.message, 'danger');
          btn.disabled = false;
          btn.textContent = 'Aplicar no Ritmo ✓';
        }
      };
    });

    msgBox.querySelectorAll('[data-chat-discard]').forEach(btn => {
      btn.onclick = () => {
        const idx = +btn.dataset.chatDiscard;
        if (messages[idx]) {
          messages[idx].planState = 'discarded';
          saveHistory();
          renderMessages();
        }
      };
    });
  }

  async function refreshStatus() {
    try {
      aiStatus = await api('ai/status');
    } catch {}
    if (metaEl) {
      metaEl.textContent = aiStatus.configured
        ? `${aiStatus.model || 'API IA'} · Conectado`
        : 'API de IA não configurada';
    }
    if (sendBtn) sendBtn.disabled = !aiStatus.configured || busy;
  }

  function toggleChat(forceState) {
    const willOpen = typeof forceState === 'boolean' ? forceState : popup.hidden;
    popup.hidden = !willOpen;
    fab.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      const drPopup = $('#drafts-popup');
      if (drPopup && !drPopup.hidden) drPopup.hidden = true;
      refreshStatus();
      renderMessages();
      setTimeout(() => input.focus(), 50);
    }
  }

  fab.onclick = () => toggleChat();
  closeBtn.onclick = () => toggleChat(false);
  clearBtn.onclick = async () => {
    if (!messages.length) return;
    if (!await confirmAction('Limpar o histórico de conversas com a IA?')) return;
    messages = [];
    saveHistory();
    renderMessages();
  };

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  form.onsubmit = async e => {
    e.preventDefault();
    const prompt = input.value.trim();
    if (!prompt || busy) return;

    messages.push({ role: 'user', text: prompt, time: timeNow() });
    input.value = '';
    busy = true;
    sendBtn.disabled = true;
    saveHistory();
    renderMessages();

    try {
      const plan = await api('ai/plan', 'POST', { prompt });
      messages.push({
        role: 'assistant',
        text: plan.summary || 'Preparei esta proposta para você revisar:',
        plan,
        planState: 'pending',
        time: timeNow()
      });
    } catch (err) {
      messages.push({
        role: 'assistant',
        text: `Erro: ${err.message}`,
        time: timeNow()
      });
    } finally {
      busy = false;
      sendBtn.disabled = !aiStatus.configured;
      saveHistory();
      renderMessages();
    }
  };
}

// ---------------------------------------------------------------------------
// Inicialização do App (PONTO 1: Bypass de Senha e Inicialização Transparente)
// ---------------------------------------------------------------------------
async function boot() {
  $('#close-dialog').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    if (window.RitmoAnimations) window.RitmoAnimations.stopActiveAnimation();
  });
  initTimer();
  initDraftsWidget();
  initAIChatWidget();

  try {
    const authData = await api('auth');
    csrfToken = authData.csrf;
  } catch (err) {
    console.error('Falha na inicialização da autenticação:', err);
  }

  window.addEventListener('hashchange', router);
  router();
}

boot();
