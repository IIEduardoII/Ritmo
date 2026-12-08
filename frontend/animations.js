'use strict';

// ---------------------------------------------------------------------------
// Ritmo — Player de Animações 3D Anatômicas (GIFs 3D Locais com Pausa Real)
// ---------------------------------------------------------------------------
window.RitmoAnimations = (() => {
  const ANIMATION_LABELS = {
    bench_press: 'Supino (empurrão horizontal)',
    fly: 'Crucifixo / Crossover',
    pulldown: 'Puxada vertical (polia / barra)',
    row: 'Remada (puxada horizontal)',
    squat: 'Agachamento',
    leg_press: 'Leg Press 45°',
    leg_extension: 'Cadeira extensora',
    leg_curl: 'Mesa / Cadeira flexora',
    hinge: 'Stiff / Elevação pélvica',
    shoulder_press: 'Desenvolvimento de ombros',
    lateral_raise: 'Elevação lateral / frontal',
    biceps_curl: 'Rosca bíceps',
    triceps_ext: 'Extensão de tríceps',
    crunch: 'Abdominal',
    plank: 'Prancha isométrica',
    calf_raise: 'Elevação de panturrilha',
    cardio_stretch: 'Cardio / Mobilidade',
    none: 'Sem animação (somente mapa + postura)'
  };

  function resolveGif(animKey, exerciseName) {
    const db = window.RITMO_EXERCISE_GIFS;
    if (!db) return null;
    if (exerciseName && db.byName && db.byName[exerciseName]) {
      return db.byName[exerciseName];
    }
    if (animKey && db.byAnim && db.byAnim[animKey]) {
      return db.byAnim[animKey];
    }
    return null;
  }

  function renderExerciseAnimation(animKey, exerciseName = '') {
    const key = ANIMATION_LABELS[animKey] ? animKey : 'cardio_stretch';
    if (key === 'none') {
      return `
        <div class="anim-stage anim-none-box">
          <span class="badge">Sem animação cadastrada</span>
          <p class="muted" style="margin:10px 0 0;font-size:13px;">
            Este exercício utiliza o <strong>Mapa Muscular</strong> ao lado e as <strong>Dicas de Execução Correta</strong> abaixo como guia postural.
          </p>
        </div>
      `;
    }

    const gifUrl = resolveGif(key, exerciseName);
    if (!gifUrl) {
      return `
        <div class="anim-stage anim-none-box">
          <span class="badge">${ANIMATION_LABELS[key]}</span>
          <p class="muted" style="margin:10px 0 0;font-size:13px;">
            Siga o <strong>Mapa Muscular</strong> e as <strong>Dicas de Postura</strong> abaixo para executar com segurança.
          </p>
        </div>
      `;
    }

    const safeName = String(exerciseName || ANIMATION_LABELS[key]).replace(/"/g, '&quot;');
    return `
      <div class="anim-stage" data-anim-stage>
        <div class="anim-header">
          <span class="badge" data-anim-status>Em execução (3D)</span>
          <div class="actions">
            <button type="button" class="secondary compact" data-anim-toggle>Pausar</button>
          </div>
        </div>
        <div class="gif-anim-viewport">
          <img src="${gifUrl}" alt="Animação 3D: ${safeName}" class="gif-anim-img" data-gif-img>
          <canvas class="gif-pause-canvas" data-gif-canvas hidden></canvas>
        </div>
      </div>
    `;
  }

  function stopActiveAnimation() {
    // GIFs nativos são limpos automaticamente quando o modal fecha
  }

  function bindAnimationControls(container) {
    const stage = container.querySelector('[data-anim-stage]');
    if (!stage) return;
    const img = stage.querySelector('[data-gif-img]');
    const canvas = stage.querySelector('[data-gif-canvas]');
    const toggleBtn = stage.querySelector('[data-anim-toggle]');
    const statusEl = stage.querySelector('[data-anim-status]');
    if (!img || !canvas || !toggleBtn) return;

    let paused = false;

    toggleBtn.onclick = () => {
      paused = !paused;
      if (paused) {
        const w = img.naturalWidth || img.clientWidth || 360;
        const h = img.naturalHeight || img.clientHeight || 360;
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        canvas.hidden = false;
        img.hidden = true;
        toggleBtn.textContent = 'Reproduzir';
        if (statusEl) statusEl.textContent = 'Pausado';
      } else {
        canvas.hidden = true;
        img.hidden = false;
        toggleBtn.textContent = 'Pausar';
        if (statusEl) statusEl.textContent = 'Em execução (3D)';
      }
    };
  }

  return { renderExerciseAnimation, bindAnimationControls, stopActiveAnimation, ANIMATION_LABELS };
})();
