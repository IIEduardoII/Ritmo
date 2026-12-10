'use strict';

// ---------------------------------------------------------------------------
// Ritmo — Motor Local 100% Offline para App Android APK (localStorage + IndexedDB)
// Ativo automaticamente dentro do APK (appassets.androidplatform.net / file://)
// ---------------------------------------------------------------------------
window.RitmoLocalAPI = (() => {
  const isStandalone =
    location.hostname === 'appassets.androidplatform.net' ||
    location.protocol === 'file:' ||
    location.protocol === 'capacitor:' ||
    Boolean(window.RITMO_STANDALONE_APK);

  const DB_KEY = 'ritmo.standalone.db.v1';
  const LEGACY_GROQ_KEY_STORAGE = 'ritmo.groq.apikey';
  const AI_CONFIG_STORAGE = 'ritmo.ai.config.v1';
  const DEFAULT_AI_URL = 'https://api.groq.com/openai/v1/chat/completions';
  const DEFAULT_AI_MODEL = 'openai/gpt-oss-120b';

  const MUSCLE_GROUPS = [
    'peito', 'costas', 'trapezio', 'lombar', 'ombros',
    'biceps', 'triceps', 'antebraco', 'abdomen',
    'quadriceps', 'posterior', 'gluteos', 'panturrilha', 'outro'
  ];

  const VALID_ANIMS = [
    'bench_press', 'fly', 'pulldown', 'row', 'squat', 'leg_press',
    'leg_extension', 'leg_curl', 'hinge', 'shoulder_press', 'lateral_raise',
    'biceps_curl', 'triceps_ext', 'crunch', 'plank', 'calf_raise', 'cardio_stretch', 'none'
  ];

  function getCatalogSource() {
    if (Array.isArray(window.RITMO_CATALOG_BR) && window.RITMO_CATALOG_BR.length) {
      return window.RITMO_CATALOG_BR;
    }
    return [];
  }

  // --- IndexedDB para fotos de evolução WebP ---
  function openPhotoDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('ritmo_photos_v1', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('photos')) {
          db.createObjectStore('photos', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbAllPhotos() {
    const db = await openPhotoDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readonly');
      const req = tx.objectStore('photos').getAll();
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => (b.taken_at + b.id).localeCompare(a.taken_at + a.id)));
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPutPhoto(photo) {
    const db = await openPhotoDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readwrite');
      tx.objectStore('photos').put(photo);
      tx.oncomplete = () => resolve(photo);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbDeletePhoto(id) {
    const db = await openPhotoDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readwrite');
      tx.objectStore('photos').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function fileToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  // --- Banco estruturado em localStorage ---
  function loadDB() {
    let db = null;
    try {
      const raw = localStorage.getItem(DB_KEY);
      if (raw) db = JSON.parse(raw);
    } catch {}
    if (!db) {
      db = {
        seq: 1000,
        exercises: [],
        routines: [],
        workouts: [],
        schedules: [],
        weights: [],
        drafts: []
      };
    }
    if (!Array.isArray(db.drafts)) db.drafts = [];
    let dirty = false;
    const cat = getCatalogSource();
    if (cat.length) {
      const existing = new Set((db.exercises || []).map(e => String(e.name || '').trim().toLowerCase()));
      let maxId = (db.exercises || []).reduce((m, e) => Math.max(m, e.id || 0), 0);
      if ((db.seq || 0) < Math.max(maxId + 10, 500)) {
        db.seq = Math.max(maxId + 10, 500);
        dirty = true;
      }
      for (const item of cat) {
        const isArr = Array.isArray(item);
        const nm = String((isArr ? item[0] : item.name) || '').trim();
        if (!nm || existing.has(nm.toLowerCase())) continue;
        const mg = String((isArr ? item[1] : item.muscle_group) || 'outro').trim().toLowerCase();
        const sec = isArr ? (item[2] || '') : (item.secondary_muscles || '');
        const equip = isArr ? (item[3] || '') : (item.equipment || '');
        const anim = isArr ? (item[4] || '') : (item.animation_key || '');
        const instr = isArr ? (item[5] || '') : (item.instructions || '');
        db.exercises.push({
          id: ++maxId,
          name: nm,
          muscle_group: MUSCLE_GROUPS.includes(mg) ? mg : 'outro',
          secondary_muscles: String(sec),
          animation_key: VALID_ANIMS.includes(anim) ? anim : 'none',
          instructions: String(instr),
          equipment: String(equip),
          custom: false
        });
        existing.add(nm.toLowerCase());
        dirty = true;
      }
      if (maxId >= db.seq) {
        db.seq = maxId + 10;
        dirty = true;
      }
    }
    if (dirty || !localStorage.getItem(DB_KEY)) saveDB(db);
    return db;
  }

  function saveDB(db) {
    localStorage.setItem(DB_KEY, JSON.stringify(db));
  }

  function nextId(db) {
    db.seq = (db.seq || 1000) + 1;
    return db.seq;
  }

  function todayStr() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function cleanSecondary(val, primary = '') {
    const arr = Array.isArray(val) ? val : String(val || '').split(',');
    const out = [];
    for (const m of arr) {
      const k = String(m || '').trim().toLowerCase();
      if (MUSCLE_GROUPS.includes(k) && k !== primary && !out.includes(k)) out.push(k);
    }
    return out.join(',');
  }

  function enrichRoutine(db, r) {
    return {
      id: r.id,
      name: r.name,
      target_muscle_groups: r.target_muscle_groups || '',
      day_of_week: r.day_of_week ?? null,
      items: (r.items || []).map(it => {
        const ex = db.exercises.find(e => e.id === it.exercise_id);
        return {
          exercise_id: it.exercise_id,
          name: ex ? ex.name : (it.name || 'Exercício'),
          muscle_group: ex ? ex.muscle_group : (it.muscle_group || 'outro'),
          secondary_muscles: ex ? (ex.secondary_muscles || '') : '',
          animation_key: ex ? (ex.animation_key || 'cardio_stretch') : 'cardio_stretch',
          instructions: ex ? (ex.instructions || '') : '',
          sets: it.sets,
          reps: it.reps,
          rest: it.rest,
          target_reps: String(it.reps || 10)
        };
      })
    };
  }

  // --- API de IA compatível com OpenAI (qualquer provedor configurado pelo usuário) ---
  function getAIConfig() {
    try {
      const raw = localStorage.getItem(AI_CONFIG_STORAGE);
      if (raw) {
        const c = JSON.parse(raw);
        return {
          apiUrl: (c.apiUrl || DEFAULT_AI_URL).trim(),
          model: (c.model || DEFAULT_AI_MODEL).trim(),
          apiKey: (c.apiKey || '').trim()
        };
      }
    } catch {}
    const legacyKey = (localStorage.getItem(LEGACY_GROQ_KEY_STORAGE) || '').trim();
    return { apiUrl: DEFAULT_AI_URL, model: DEFAULT_AI_MODEL, apiKey: legacyKey };
  }

  function setAIConfig({ apiUrl, model, apiKey } = {}) {
    const cur = getAIConfig();
    const rawKey = apiKey !== undefined ? String(apiKey || '').trim() : cur.apiKey;
    const keyMatch = rawKey.match(/(?:gsk_|sk-)[A-Za-z0-9_-]+/);
    const cleanKey = keyMatch ? keyMatch[0] : rawKey;
    const cfg = {
      apiUrl: (apiUrl !== undefined ? String(apiUrl || '').trim() : cur.apiUrl) || DEFAULT_AI_URL,
      model: (model !== undefined ? String(model || '').trim() : cur.model) || DEFAULT_AI_MODEL,
      apiKey: cleanKey
    };
    localStorage.setItem(AI_CONFIG_STORAGE, JSON.stringify(cfg));
    if (cleanKey) localStorage.setItem(LEGACY_GROQ_KEY_STORAGE, cleanKey);
    else localStorage.removeItem(LEGACY_GROQ_KEY_STORAGE);
    return cfg;
  }

  function getGroqKey() {
    return getAIConfig().apiKey;
  }

  function setGroqKey(raw) {
    return Boolean(setAIConfig({ apiKey: raw }).apiKey);
  }

  async function callAIJson(systemPrompt, userMessage, maxTokens = 2048) {
    const cfg = getAIConfig();
    if (!cfg.apiKey) throw new Error('Configure sua API de IA no ícone ⚙ do chat.');
    const res = await fetch(cfg.apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.25,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMessage }
        ]
      })
    });
    if (!res.ok) {
      if (res.status === 401) throw new Error('Chave da API de IA inválida ou sem permissão.');
      if (res.status === 429) throw new Error('Limite da API de IA atingido momentaneamente.');
      throw new Error(`API de IA retornou erro HTTP ${res.status}.`);
    }
    const env = await res.json();
    return JSON.parse(env.choices[0].message.content);
  }

  function inferLocal(name) {
    const n = String(name || '').toLowerCase();
    if (n.includes('supino')) return { muscle_group: 'peito', secondary_muscles: ['triceps', 'ombros'], animation_key: 'bench_press', equipment: 'Barra/Halteres', instructions: 'Mantenha escápulas retraídas e controle a descida até a linha do peito.' };
    if (n.includes('crucifixo') || n.includes('crossover')) return { muscle_group: 'peito', secondary_muscles: ['ombros'], animation_key: 'fly', equipment: 'Máquina/Polia', instructions: 'Mantenha cotovelos semiflexionados e controle toda a amplitude.' };
    if (n.includes('puxada') || n.includes('barra fixa')) return { muscle_group: 'costas', secondary_muscles: ['trapezio', 'biceps'], animation_key: 'pulldown', equipment: 'Polia/Barra', instructions: 'Peito aberto, puxe levando os cotovelos para baixo.' };
    if (n.includes('remada')) return { muscle_group: 'costas', secondary_muscles: ['trapezio', 'biceps', 'lombar'], animation_key: 'row', equipment: 'Barra/Cabo', instructions: 'Coluna neutra e aproxime as escápulas no final da puxada.' };
    if (n.includes('agachamento') || n.includes('afundo')) return { muscle_group: 'quadriceps', secondary_muscles: ['gluteos', 'posterior'], animation_key: 'squat', equipment: 'Livre', instructions: 'Coluna neutra e joelhos alinhados com a ponta dos pés.' };
    if (n.includes('stiff') || n.includes('pélvica') || n.includes('pelvica')) return { muscle_group: 'posterior', secondary_muscles: ['gluteos', 'lombar'], animation_key: 'hinge', equipment: 'Halteres/Barra', instructions: 'Conduza o movimento pelo quadril mantendo a coluna neutra.' };
    if (n.includes('rosca')) return { muscle_group: 'biceps', secondary_muscles: ['antebraco'], animation_key: 'biceps_curl', equipment: 'Halteres/Barra', instructions: 'Cotovelos fixos ao lado do corpo sem balançar o tronco.' };
    if (n.includes('tríceps') || n.includes('triceps')) return { muscle_group: 'triceps', secondary_muscles: ['antebraco'], animation_key: 'triceps_ext', equipment: 'Polia/Halter', instructions: 'Cotovelos estáveis e extensão completa controlada.' };
    if (n.includes('elevação') || n.includes('desenvolvimento')) return { muscle_group: 'ombros', secondary_muscles: ['trapezio'], animation_key: 'lateral_raise', equipment: 'Halteres', instructions: 'Mantenha tronco firme e controle a descida.' };
    if (n.includes('abdominal') || n.includes('prancha')) return { muscle_group: 'abdomen', secondary_muscles: [], animation_key: 'crunch', equipment: 'Peso corporal', instructions: 'Contraia o abdômen controlando a respiração.' };
    if (n.includes('panturrilha')) return { muscle_group: 'panturrilha', secondary_muscles: [], animation_key: 'calf_raise', equipment: 'Máquina/Degrau', instructions: 'Amplitude completa com pausa curta no ponto mais alto.' };
    return { muscle_group: 'outro', secondary_muscles: [], animation_key: 'none', equipment: '', instructions: 'Execute o movimento de forma controlada mantendo a coluna neutra.' };
  }

  // --- Roteador Local de API ---
  async function request(endpoint, method = 'GET', body = null, isForm = false) {
    const [path, queryStr] = endpoint.split('?');
    const qs = new URLSearchParams(queryStr || '');
    const db = loadDB();

    if (path === 'health') {
      return { status: 'ok', version: '1.0.0-beta.2', standalone_apk: true };
    }
    if (path === 'auth') {
      return { csrf: 'local-apk', authenticated: true, single_user: true, version: '1.0.0-beta.2', user: { id: 1, name: 'Atleta' } };
    }
    if (path === 'logout') return { ok: true };

    // --- EXERCÍCIOS ---
    if (path === 'exercises' && method === 'GET') {
      const m = (qs.get('muscle') || '').trim().toLowerCase();
      return db.exercises
        .filter(e => !m || e.muscle_group === m)
        .sort((a, b) => a.muscle_group.localeCompare(b.muscle_group) || a.name.localeCompare(b.name));
    }
    if (path === 'exercises' && method === 'POST') {
      const name = String(body.name || '').trim();
      if (!name) throw new Error('Nome: informe entre 1 e 100 caracteres.');
      if (db.exercises.some(e => e.name.toLowerCase() === name.toLowerCase())) {
        throw new Error('Esse nome já existe.');
      }
      const mg = MUSCLE_GROUPS.includes(body.muscle_group) ? body.muscle_group : 'outro';
      const ex = {
        id: nextId(db),
        name,
        muscle_group: mg,
        secondary_muscles: cleanSecondary(body.secondary_muscles, mg),
        animation_key: VALID_ANIMS.includes(body.animation_key) ? body.animation_key : 'none',
        instructions: String(body.instructions || '').trim(),
        equipment: String(body.equipment || '').trim(),
        custom: true
      };
      db.exercises.push(ex);
      saveDB(db);
      return ex;
    }
    const exMatch = path.match(/^exercises\/(\d+)$/);
    if (exMatch) {
      const id = +exMatch[1];
      const ex = db.exercises.find(e => e.id === id);
      if (!ex) throw new Error('Registro não encontrado.');
      if (method === 'DELETE') {
        if (!ex.custom) throw new Error('Exercícios do catálogo padrão não podem ser excluídos.');
        if (db.routines.some(r => r.items.some(i => i.exercise_id === id))) {
          throw new Error('Remova o exercício de todas as rotinas antes de excluir.');
        }
        db.exercises = db.exercises.filter(e => e.id !== id);
        saveDB(db);
        return { ok: true };
      }
      if (method === 'PUT') {
        ex.name = String(body.name || ex.name).trim();
        ex.muscle_group = MUSCLE_GROUPS.includes(body.muscle_group) ? body.muscle_group : ex.muscle_group;
        if ('secondary_muscles' in body) ex.secondary_muscles = cleanSecondary(body.secondary_muscles, ex.muscle_group);
        if (VALID_ANIMS.includes(body.animation_key)) ex.animation_key = body.animation_key;
        if ('equipment' in body) ex.equipment = String(body.equipment || '').trim();
        if ('instructions' in body) ex.instructions = String(body.instructions || '').trim();
        saveDB(db);
        return ex;
      }
    }

    // --- ROTINAS ---
    if (path === 'routines' && method === 'GET') {
      return db.routines.map(r => enrichRoutine(db, r));
    }
    if (path === 'routines' && method === 'POST') {
      const r = {
        id: nextId(db),
        name: String(body.name || '').trim(),
        target_muscle_groups: String(body.target_muscle_groups || ''),
        day_of_week: body.day_of_week ?? null,
        items: (body.items || []).map(it => ({
          exercise_id: +it.exercise_id,
          sets: +it.sets || 3,
          reps: +it.reps || 10,
          rest: +it.rest || 90
        }))
      };
      if (!r.name || !r.items.length) throw new Error('Informe nome e pelo menos 1 exercício.');
      db.routines.push(r);
      saveDB(db);
      return enrichRoutine(db, r);
    }
    const rotMatch = path.match(/^routines\/(\d+)$/);
    if (rotMatch) {
      const id = +rotMatch[1];
      const r = db.routines.find(x => x.id === id);
      if (!r) throw new Error('Rotina não encontrada.');
      if (method === 'DELETE') {
        db.routines = db.routines.filter(x => x.id !== id);
        saveDB(db);
        return { ok: true };
      }
      if (method === 'PUT') {
        r.name = String(body.name || r.name).trim();
        r.target_muscle_groups = String(body.target_muscle_groups || '');
        r.items = (body.items || []).map(it => ({
          exercise_id: +it.exercise_id,
          sets: +it.sets || 3,
          reps: +it.reps || 10,
          rest: +it.rest || 90
        }));
        saveDB(db);
        return enrichRoutine(db, r);
      }
    }

    // --- TREINOS ---
    if (path === 'workouts/active' && method === 'GET') {
      const active = [...db.workouts].reverse().find(w => !w.finished_at);
      return active || null;
    }
    if (path === 'workouts' && method === 'GET') {
      const month = qs.get('month') || todayStr().slice(0, 7);
      return db.workouts
        .filter(w => w.finished_at && (w.session_date || w.started_at.slice(0, 10)).startsWith(month))
        .sort((a, b) => b.started_at.localeCompare(a.started_at));
    }
    function buildWorkoutItem(exId, setsN, repsN, restN, pos) {
      const ex = db.exercises.find(e => e.id === exId);
      let lastLoad = 0, lastReps = repsN;
      for (const past of [...db.workouts].reverse()) {
        if (!past.finished_at) continue;
        const pi = past.items.find(x => x.exercise_id === exId);
        if (!pi) continue;
        const doneSet = [...pi.sets].reverse().find(s => s.done);
        if (doneSet) { lastLoad = doneSet.load; lastReps = doneSet.reps; break; }
      }
      return {
        id: nextId(db),
        exercise_id: exId,
        name: ex ? ex.name : 'Exercício',
        position: pos,
        rest: restN,
        notes: '',
        sets: Array.from({ length: setsN }, (_, n) => ({
          id: nextId(db),
          position: n,
          reps: lastReps,
          load: lastLoad,
          done: false,
          rpe: null
        }))
      };
    }

    if (path === 'workouts' && method === 'POST') {
      if (db.workouts.some(w => !w.finished_at)) {
        throw new Error('Já existe um treino em andamento. Retome ou descarte esse treino.');
      }
      if (!body || !body.routine_id) {
        const freeName = String((body && body.name) || 'Treino Livre').trim().slice(0, 100) || 'Treino Livre';
        const rawItems = Array.isArray(body && body.items) ? body.items : [];
        const w = {
          id: nextId(db),
          routine_id: null,
          routine_name: freeName,
          started_at: nowIso(),
          finished_at: null,
          session_date: todayStr(),
          notes: '',
          items: rawItems.map((it, pos) => buildWorkoutItem(+it.exercise_id, +it.sets || 3, +it.reps || 10, +it.rest || 90, pos))
        };
        db.workouts.push(w);
        saveDB(db);
        return w;
      }
      const r = db.routines.find(x => x.id === +body.routine_id);
      if (!r) throw new Error('Rotina não encontrada.');
      const sched = body.schedule_id ? db.schedules.find(s => s.id === +body.schedule_id) : null;
      const w = {
        id: nextId(db),
        routine_id: r.id,
        routine_name: r.name,
        started_at: nowIso(),
        finished_at: null,
        session_date: todayStr(),
        notes: '',
        items: r.items.map((it, pos) => buildWorkoutItem(it.exercise_id, it.sets, it.reps, it.rest, pos))
      };
      db.workouts.push(w);
      if (sched) sched.workout_id = w.id;
      saveDB(db);
      return w;
    }

    const wAddItemMatch = path.match(/^workouts\/(\d+)\/items$/);
    if (wAddItemMatch && method === 'POST') {
      const w = db.workouts.find(x => x.id === +wAddItemMatch[1]);
      if (!w || w.finished_at) throw new Error('Treino ativo não encontrado.');
      const ex = db.exercises.find(e => e.id === +body.exercise_id);
      if (!ex) throw new Error('Exercício não encontrado.');
      w.items.push(buildWorkoutItem(ex.id, +body.sets || 3, +body.reps || 10, +body.rest || 90, w.items.length));
      saveDB(db);
      return w;
    }
    const wDelItemMatch = path.match(/^workouts\/(\d+)\/items\/(\d+)$/);
    if (wDelItemMatch && method === 'DELETE') {
      const w = db.workouts.find(x => x.id === +wDelItemMatch[1]);
      if (!w || w.finished_at) throw new Error('Treino ativo não encontrado.');
      w.items = w.items.filter(it => it.id !== +wDelItemMatch[2]);
      w.items.forEach((it, idx) => { it.position = idx; });
      saveDB(db);
      return w;
    }
    const wAddSetMatch = path.match(/^workouts\/(\d+)\/items\/(\d+)\/sets$/);
    if (wAddSetMatch && method === 'POST') {
      const w = db.workouts.find(x => x.id === +wAddSetMatch[1]);
      if (!w || w.finished_at) throw new Error('Treino ativo não encontrado.');
      const item = w.items.find(it => it.id === +wAddSetMatch[2]);
      if (!item) throw new Error('Exercício não encontrado no treino.');
      if (item.sets.length >= 20) throw new Error('Limite máximo de 20 séries.');
      const prev = item.sets[item.sets.length - 1];
      item.sets.push({
        id: nextId(db),
        position: item.sets.length,
        reps: prev ? prev.reps : 10,
        load: prev ? prev.load : 0,
        done: false,
        rpe: null
      });
      saveDB(db);
      return w;
    }
    const wMatch = path.match(/^workouts\/(\d+)$/);
    if (wMatch) {
      const id = +wMatch[1];
      const w = db.workouts.find(x => x.id === id);
      if (!w) throw new Error('Treino não encontrado.');
      if (method === 'GET') return w;
      if (method === 'DELETE') {
        db.schedules.forEach(s => { if (s.workout_id === id) s.workout_id = null; });
        db.workouts = db.workouts.filter(x => x.id !== id);
        saveDB(db);
        return { ok: true };
      }
      if (method === 'PUT') {
        if (w.finished_at) throw new Error('Treino já finalizado.');
        w.notes = String(body.notes || '');
        if (Array.isArray(body.items)) {
          body.items.forEach((ed, idx) => {
            if (!w.items[idx]) return;
            w.items[idx].notes = String(ed.notes || '');
            (ed.sets || []).forEach((sv, sIdx) => {
              if (!w.items[idx].sets[sIdx]) return;
              w.items[idx].sets[sIdx].reps = Math.max(0, +sv.reps || 0);
              w.items[idx].sets[sIdx].load = Math.max(0, +sv.load || 0);
              w.items[idx].sets[sIdx].done = Boolean(sv.done);
            });
          });
        }
        if (body.finish) {
          if (!w.items.some(i => i.sets.some(s => s.done))) {
            throw new Error('Conclua pelo menos uma série antes de finalizar.');
          }
          w.finished_at = nowIso();
        }
        saveDB(db);
        return w;
      }
    }

    // --- HISTÓRICO ---
    const hMatch = path.match(/^history\/(\d+)$/);
    if (hMatch && method === 'GET') {
      const exId = +hMatch[1];
      const rows = [];
      db.workouts
        .filter(w => w.finished_at)
        .sort((a, b) => a.started_at.localeCompare(b.started_at))
        .forEach(w => {
          w.items.filter(i => i.exercise_id === exId).forEach(i => {
            i.sets.filter(s => s.done).forEach(s => {
              rows.push({ date: w.started_at, name: i.name, reps: s.reps, load: s.load });
            });
          });
        });
      return rows;
    }

    // --- CALENDÁRIO E AGENDAMENTOS ---
    if (path === 'calendar/month' && method === 'GET') {
      const month = qs.get('month') || todayStr().slice(0, 7);
      const trained = new Set(db.workouts.filter(w => w.finished_at && (w.session_date || w.started_at.slice(0, 10)).startsWith(month)).map(w => w.session_date || w.started_at.slice(0, 10)));
      const scheduled = new Set(db.schedules.filter(s => !s.workout_id && s.scheduled_at.startsWith(month)).map(s => s.scheduled_at.slice(0, 10)));
      return { month, trained_dates: [...trained], scheduled_dates: [...scheduled] };
    }
    const dayMatch = path.match(/^calendar\/day\/(\d{4}-\d{2}-\d{2})$/);
    if (dayMatch && method === 'GET') {
      const d = dayMatch[1];
      const today = todayStr();
      const is_past = d < today, is_today = d === today, is_future = d > today;
      const dayWorkouts = db.workouts.filter(w => (w.session_date || w.started_at.slice(0, 10)) === d).reverse();
      const finished = dayWorkouts.find(w => w.finished_at) || null;
      const active = dayWorkouts.find(w => !w.finished_at) || null;
      const scheds = db.schedules.filter(s => s.scheduled_at.slice(0, 10) === d);

      let state = 'future_empty', can_schedule = true;
      if (is_past) { state = finished ? 'past_trained' : 'past_rest'; can_schedule = false; }
      else if (is_today) {
        if (finished) { state = 'today_trained'; can_schedule = false; }
        else if (active || scheds.length) { state = 'today_ready'; can_schedule = false; }
        else { state = 'today_idle'; can_schedule = true; }
      } else {
        state = scheds.length ? 'future_scheduled' : 'future_empty';
      }
      return { date: d, state, is_past, is_today, is_future, can_schedule, workout: finished || active, schedules: scheds };
    }
    if (path === 'schedules' && method === 'POST') {
      const stamp = String(body.scheduled_at || '');
      if (stamp.slice(0, 10) < todayStr()) throw new Error('Não é permitido agendar treinos em datas passadas.');
      const r = db.routines.find(x => x.id === +body.routine_id);
      if (!r) throw new Error('Rotina não encontrada.');
      const entry = { id: nextId(db), routine_id: r.id, routine_name: r.name, scheduled_at: stamp, workout_id: null };
      db.schedules.push(entry);
      saveDB(db);
      return { id: entry.id };
    }
    const scMatch = path.match(/^schedules\/(\d+)$/);
    if (scMatch && method === 'DELETE') {
      db.schedules = db.schedules.filter(s => s.id !== +scMatch[1]);
      saveDB(db);
      return { ok: true };
    }

    // --- BIOMETRIA (PESO) ---
    if (path === 'metrics/weight' && method === 'GET') {
      const sorted = [...db.weights].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
      let prev = null;
      const res = sorted.map(r => {
        const delta = prev !== null ? Number((r.weight - prev).toFixed(2)) : 0;
        prev = r.weight;
        return { ...r, delta };
      });
      return res.reverse();
    }
    if (path === 'metrics/weight' && method === 'POST') {
      const w = parseFloat(body.weight);
      if (!(w >= 20 && w <= 500)) throw new Error('Peso: informe entre 20 e 500 kg.');
      const rec = String(body.recorded_at || todayStr()).slice(0, 10);
      const ex = db.weights.find(x => x.recorded_at === rec);
      if (ex) { ex.weight = w; ex.notes = String(body.notes || ''); saveDB(db); return ex; }
      const item = { id: nextId(db), weight: w, notes: String(body.notes || ''), recorded_at: rec };
      db.weights.push(item);
      saveDB(db);
      return item;
    }
    const wtMatch = path.match(/^metrics\/weight\/(\d+)$/);
    if (wtMatch && method === 'DELETE') {
      db.weights = db.weights.filter(x => x.id !== +wtMatch[1]);
      saveDB(db);
      return { ok: true };
    }

    // --- FOTOS DE EVOLUÇÃO (IndexedDB) ---
    if (path === 'evolution/photos' && method === 'GET') {
      return await idbAllPhotos();
    }
    if (path === 'evolution/photos' && method === 'POST') {
      const file = isForm ? body.get('photo') : null;
      if (!file) throw new Error('Selecione uma foto.');
      const dataUrl = await fileToDataURL(file);
      const photo = {
        id: nextId(db),
        photo_path: dataUrl,
        angle: isForm ? (body.get('angle') || 'frontal') : 'frontal',
        taken_at: isForm ? (body.get('taken_at') || todayStr()) : todayStr(),
        metric_id: null
      };
      saveDB(db);
      await idbPutPhoto(photo);
      return photo;
    }
    const phMatch = path.match(/^evolution\/photos\/(\d+)$/);
    if (phMatch && method === 'DELETE') {
      await idbDeletePhoto(+phMatch[1]);
      return { ok: true };
    }

    // --- RASCUNHOS PERSISTENTES ---
    if (path === 'drafts' && method === 'GET') {
      return [...(db.drafts || [])].sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || '') || b.id - a.id);
    }
    if (path === 'drafts' && method === 'POST') {
      const title = String(body.title || '').trim().slice(0, 120);
      const content = String(body.content || '').trim().slice(0, 4000);
      if (!title && !content) throw new Error('Informe um título ou texto para o rascunho.');
      const tag = String(body.tag || 'treino').trim().slice(0, 40) || 'treino';
      const ts = nowIso();
      const dr = { id: nextId(db), title, content, tag, created_at: ts, updated_at: ts };
      db.drafts.push(dr);
      saveDB(db);
      return dr;
    }
    const drMatch = path.match(/^drafts\/(\d+)$/);
    if (drMatch) {
      const id = +drMatch[1];
      const dr = (db.drafts || []).find(x => x.id === id);
      if (!dr) throw new Error('Rascunho não encontrado.');
      if (method === 'DELETE') {
        db.drafts = db.drafts.filter(x => x.id !== id);
        saveDB(db);
        return { ok: true };
      }
      if (method === 'PUT') {
        if (body.title !== undefined) dr.title = String(body.title || '').trim().slice(0, 120);
        if (body.content !== undefined) dr.content = String(body.content || '').trim().slice(0, 4000);
        if (body.tag !== undefined) dr.tag = String(body.tag || 'treino').trim().slice(0, 40) || 'treino';
        if (!dr.title && !dr.content) throw new Error('O rascunho não pode ficar vazio.');
        dr.updated_at = nowIso();
        saveDB(db);
        return dr;
      }
    }

    // --- MAPA MUSCULAR DA SEMANA ---
    if (path === 'calendar/week-muscles' && method === 'GET') {
      const end = new Date();
      const start = new Date(end.getTime() - 6 * 86400000);
      const fmt = dt => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(dt);
      const startStr = fmt(start), endStr = fmt(end);
      const ws = db.workouts.filter(w => {
        if (!w.finished_at) return false;
        const sd = w.session_date || (w.started_at || '').slice(0, 10);
        return sd >= startStr && sd <= endStr;
      });
      const primary = [], secondary = [];
      for (const w of ws) {
        for (const it of w.items || []) {
          const ex = db.exercises.find(e => e.id === it.exercise_id);
          if (!ex) continue;
          const mg = (ex.muscle_group || '').trim().toLowerCase();
          if (MUSCLE_GROUPS.includes(mg) && mg !== 'outro' && !primary.includes(mg)) primary.push(mg);
          for (const s of String(ex.secondary_muscles || '').split(',')) {
            const sg = s.trim().toLowerCase();
            if (MUSCLE_GROUPS.includes(sg) && sg !== 'outro' && !secondary.includes(sg)) secondary.push(sg);
          }
        }
      }
      return {
        days: 7,
        start_date: startStr,
        end_date: endStr,
        workouts_count: ws.length,
        primary,
        secondary: secondary.filter(s => !primary.includes(s))
      };
    }

    // --- PUSH (desabilitado no APK offline) ---
    if (path.startsWith('push/')) return { publicKey: '', success: true, sent: 0, total: 0 };

    // --- ASSISTENTE IA (API OpenAI-compatível configurável) ---
    if (path === 'ai/status') {
      const cfg = getAIConfig();
      return { configured: Boolean(cfg.apiKey), model: cfg.model, api_url: cfg.apiUrl, standalone_apk: true };
    }
    if (path === 'ai/exercise-suggest' && method === 'POST') {
      const name = String(body.name || '').trim();
      if (getAIConfig().apiKey) {
        try {
          const parsed = await callAIJson(
            `Especialista em musculação (pt-BR). Retorne JSON: {"muscle_group":"...","secondary_muscles":[],"equipment":"","animation_key":"...","instructions":""}. Grupos: ${MUSCLE_GROUPS.join(',')}. Animações: ${VALID_ANIMS.join(',')}.`,
            `Exercício: ${name}`,
            512
          );
          return { ...parsed, source: 'ai' };
        } catch {}
      }
      return { ...inferLocal(name), source: 'local' };
    }
    if (path === 'ai/plan' && method === 'POST') {
      const prompt = String(body.prompt || '').trim();
      const exLines = db.exercises.map(e => `${e.id}:${e.name}[${e.muscle_group}]`).join(', ');
      const rotCtx = db.routines.map(r => enrichRoutine(db, r));
      const sys =
        `Assistente de treinos Ritmo (pt-BR). Interprete pedidos para CRIAR/EDITAR exercícios e rotinas e INICIAR treinos. ` +
        `Responda APENAS JSON com chaves: summary, create_exercises, update_exercises, create_routines, update_routines, start_workout (null ou {"routine_id":1,"routine_name":"Nome"}). ` +
        `Grupos válidos: ${MUSCLE_GROUPS.join(',')}. Animações válidas: ${VALID_ANIMS.join(',')}.`;
      const usr = `Exercícios (id:Nome[grupo]): ${exLines}\nRotinas: ${JSON.stringify(rotCtx)}\nPedido: ${prompt}`;
      return await callAIJson(sys, usr, 2048);
    }
    if (path === 'ai/apply' && method === 'POST') {
      const created_exercises = [], updated_exercises = [], created_routines = [], updated_routines = [];
      const createdRotObjs = {};
      for (const item of body.create_exercises || []) {
        const name = String(item.name || '').trim();
        if (!name || db.exercises.some(e => e.name.toLowerCase() === name.toLowerCase())) continue;
        const mg = MUSCLE_GROUPS.includes(item.muscle_group) ? item.muscle_group : 'outro';
        const ex = {
          id: nextId(db), name, muscle_group: mg,
          secondary_muscles: cleanSecondary(item.secondary_muscles, mg),
          animation_key: VALID_ANIMS.includes(item.animation_key) ? item.animation_key : 'none',
          instructions: String(item.instructions || '').trim(),
          equipment: String(item.equipment || '').trim(),
          custom: true
        };
        db.exercises.push(ex);
        created_exercises.push(ex);
      }
      for (const item of body.update_exercises || []) {
        const ex = db.exercises.find(e => e.id === item.id);
        if (!ex) continue;
        if (item.name) ex.name = String(item.name).trim();
        if (MUSCLE_GROUPS.includes(item.muscle_group)) ex.muscle_group = item.muscle_group;
        if (item.secondary_muscles !== undefined) ex.secondary_muscles = cleanSecondary(item.secondary_muscles, ex.muscle_group);
        if (VALID_ANIMS.includes(item.animation_key)) ex.animation_key = item.animation_key;
        if (item.instructions !== undefined) ex.instructions = String(item.instructions);
        updated_exercises.push(ex);
      }
      const resolveEx = ref => {
        if (ref.exercise_id) return db.exercises.find(e => e.id === ref.exercise_id);
        const nm = String(ref.exercise_name || ref.name || '').trim().toLowerCase();
        return db.exercises.find(e => e.name.toLowerCase() === nm);
      };
      for (const rot of body.create_routines || []) {
        const items = (rot.items || []).map(it => {
          const ex = resolveEx(it);
          return ex ? { exercise_id: ex.id, sets: +it.sets || 3, reps: +it.reps || 10, rest: +it.rest || 90 } : null;
        }).filter(Boolean);
        if (!rot.name || !items.length) continue;
        const r = { id: nextId(db), name: String(rot.name).trim(), target_muscle_groups: cleanSecondary(rot.target_muscle_groups), day_of_week: null, items };
        db.routines.push(r);
        createdRotObjs[r.name.toLowerCase()] = r;
        created_routines.push(enrichRoutine(db, r));
      }
      for (const rot of body.update_routines || []) {
        const r = db.routines.find(x => x.id === rot.id);
        if (!r) continue;
        if (rot.name) r.name = String(rot.name).trim();
        if (Array.isArray(rot.items) && rot.items.length) {
          const items = rot.items.map(it => {
            const ex = resolveEx(it);
            return ex ? { exercise_id: ex.id, sets: +it.sets || 3, reps: +it.reps || 10, rest: +it.rest || 90 } : null;
          }).filter(Boolean);
          if (items.length) r.items = items;
        }
        createdRotObjs[r.name.toLowerCase()] = r;
        updated_routines.push(enrichRoutine(db, r));
      }

      let started_workout = null;
      let start_warning = '';
      if (body.start_workout && typeof body.start_workout === 'object') {
        if (db.workouts.some(w => !w.finished_at)) {
          start_warning = 'Já existe um treino em andamento. Finalize ou descarte antes de iniciar outro.';
        } else {
          const sw = body.start_workout;
          let targetR = sw.routine_id ? db.routines.find(x => x.id === +sw.routine_id) : null;
          if (!targetR && (sw.routine_name || sw.name)) {
            const rn = String(sw.routine_name || sw.name).trim().toLowerCase();
            targetR = createdRotObjs[rn] || db.routines.find(x => x.name.trim().toLowerCase() === rn) || db.routines.find(x => x.name.trim().toLowerCase().includes(rn));
          }
          if (targetR && (targetR.items || []).length) {
            const w = {
              id: nextId(db),
              routine_id: targetR.id,
              routine_name: targetR.name,
              started_at: nowIso(),
              finished_at: null,
              session_date: todayStr(),
              notes: '',
              items: targetR.items.map((it, pos) => {
                const ex = db.exercises.find(e => e.id === it.exercise_id);
                let lastLoad = 0, lastReps = it.reps;
                const finished = db.workouts.filter(x => x.finished_at).reverse();
                for (const fw of finished) {
                  const fi = fw.items.find(x => x.exercise_id === it.exercise_id);
                  if (fi) {
                    const doneSet = [...fi.sets].reverse().find(s => s.done);
                    if (doneSet) { lastLoad = doneSet.load; lastReps = doneSet.reps; break; }
                  }
                }
                return {
                  id: nextId(db),
                  exercise_id: it.exercise_id,
                  name: ex ? ex.name : 'Exercício',
                  position: pos,
                  rest: it.rest,
                  notes: '',
                  sets: Array.from({ length: it.sets }, (_, n) => ({
                    id: nextId(db), position: n, reps: lastReps, load: lastLoad, done: false, rpe: null
                  }))
                };
              })
            };
            db.workouts.push(w);
            started_workout = w;
          } else {
            start_warning = 'Rotina solicitada para iniciar não foi encontrada ou está vazia.';
          }
        }
      }

      saveDB(db);
      return { ok: true, created_exercises, updated_exercises, created_routines, updated_routines, started_workout, start_warning };
    }

    throw new Error(`Endpoint local não suportado: ${endpoint}`);
  }

  return { enabled: isStandalone, request, getAIConfig, setAIConfig, getGroqKey, setGroqKey };
})();
