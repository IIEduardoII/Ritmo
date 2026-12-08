'use strict';

// ---------------------------------------------------------------------------
// Ritmo — Mapa Muscular Anatômico Realista de Alta Fidelidade (SVG + Interativo)
// ---------------------------------------------------------------------------
window.RitmoAnatomy = (() => {
  const LABELS = {
    peito: 'Peito',
    costas: 'Costas (Dorsais)',
    trapezio: 'Trapézio',
    lombar: 'Lombar',
    ombros: 'Ombros',
    biceps: 'Bíceps',
    triceps: 'Tríceps',
    antebraco: 'Antebraço',
    abdomen: 'Abdômen',
    quadriceps: 'Quadríceps',
    posterior: 'Posterior de Coxa',
    gluteos: 'Glúteos',
    panturrilha: 'Panturrilha',
    outro: 'Corpo Inteiro / Cardio'
  };

  // Mapeamento dos slugs anatômicos de alta fidelidade para os grupos do Ritmo
  const SLUG_TO_GROUP = {
    chest: 'peito',
    'upper-back': 'costas',
    trapezius: 'trapezio',
    'lower-back': 'lombar',
    deltoids: 'ombros',
    biceps: 'biceps',
    triceps: 'triceps',
    forearm: 'antebraco',
    abs: 'abdomen',
    obliques: 'abdomen',
    quadriceps: 'quadriceps',
    adductors: 'quadriceps',
    hamstring: 'posterior',
    gluteal: 'gluteos',
    calves: 'panturrilha',
    tibialis: 'panturrilha'
  };

  const STRUCTURAL_SLUGS = new Set(['head', 'hair', 'neck', 'knees', 'ankles', 'feet', 'hands']);

  function toSet(input) {
    if (!input) return new Set();
    if (Array.isArray(input)) {
      return new Set(input.map(x => String(x || '').trim().toLowerCase()).filter(Boolean));
    }
    return new Set(String(input).split(',').map(x => x.trim().toLowerCase()).filter(Boolean));
  }

  function renderSideSvg(side, viewBox, outlinePath, parts, primarySet, secondarySet, interactive) {
    const label = side === 'front' ? 'Frente' : 'Costas';
    const renderedParts = parts.map(part => {
      const slug = part.slug;
      const group = SLUG_TO_GROUP[slug];

      if (STRUCTURAL_SLUGS.has(slug) || !group) {
        const structCls = slug === 'hair' ? 'anatomy-hair' : 'anatomy-base-part';
        return part.paths.map(d => `<path d="${d}" class="${structCls}"/>`).join('');
      }

      let cls = interactive ? 'muscle-region is-clickable' : 'muscle-region';
      if (primarySet.has(group)) cls += ' is-primary';
      else if (secondarySet.has(group)) cls += ' is-secondary';
      else if (primarySet.has('outro') && !interactive) cls += ' is-secondary';

      const title = LABELS[group] || group;
      const interactiveAttrs = interactive
        ? `data-muscle="${group}" tabindex="0" role="button" aria-label="${title}"`
        : `data-muscle="${group}"`;

      return part.paths
        .map(d => `<path d="${d}" class="${cls}" ${interactiveAttrs}><title>${title}</title></path>`)
        .join('');
    }).join('');

    return `
      <div class="anatomy-figure">
        <span class="anatomy-view-label">${label}</span>
        <svg viewBox="${viewBox}" role="img" aria-label="Mapa muscular anatômico — ${label}">
          ${outlinePath ? `<path d="${outlinePath}" class="anatomy-outline"/>` : ''}
          ${renderedParts}
        </svg>
      </div>
    `;
  }

  function renderMuscleMap(primaryInput, secondaryInput = '', opts = {}) {
    const data = window.RITMO_ANATOMY_DATA;
    if (!data) {
      return '<p class="muted">Carregando mapa muscular…</p>';
    }

    const primarySet = toSet(primaryInput);
    const secondarySet = toSet(secondaryInput);
    primarySet.forEach(m => secondarySet.delete(m));
    const compact = Boolean(opts.compact);
    const interactive = Boolean(opts.interactive);
    const hideLegend = Boolean(opts.hideLegend);

    const primaryList = [...primarySet].map(g => `<span class="muscle-tag primary">${LABELS[g] || g}</span>`).join('');
    const secondaryList = [...secondarySet].map(g => `<span class="muscle-tag secondary">${LABELS[g] || g}</span>`).join('');

    return `
      <div class="anatomy-wrap ${compact ? 'is-compact' : ''} ${interactive ? 'is-interactive' : ''}" data-anatomy-root>
        ${interactive ? `<div class="anatomy-hover-bar"><span data-anatomy-hover>Clique em um músculo no corpo para filtrar</span></div>` : ''}
        <div class="anatomy-figures">
          ${renderSideSvg('front', data.viewBoxFront, data.outlineFront, data.front, primarySet, secondarySet, interactive)}
          ${renderSideSvg('back', data.viewBoxBack, data.outlineBack, data.back, primarySet, secondarySet, interactive)}
        </div>

        ${(compact || hideLegend) ? '' : `
          <div class="anatomy-legend">
            <div class="legend-row">
              <span class="legend-dot primary"></span>
              <span>Principal:</span>
              <div class="legend-tags">${primaryList || '<span class="muted">—</span>'}</div>
            </div>
            ${secondaryList ? `
              <div class="legend-row">
                <span class="legend-dot secondary"></span>
                <span>Secundários:</span>
                <div class="legend-tags">${secondaryList}</div>
              </div>
            ` : ''}
          </div>
        `}
      </div>
    `;
  }

  function bindInteractiveMap(container, onSelect) {
    const root = container.querySelector('[data-anatomy-root]');
    if (!root) return;
    const hoverLabel = root.querySelector('[data-anatomy-hover]');
    const defaultText = hoverLabel ? hoverLabel.textContent : '';

    root.querySelectorAll('[data-muscle].is-clickable').forEach(el => {
      const group = el.dataset.muscle;
      const name = LABELS[group] || group;

      const highlightHover = on => {
        root.querySelectorAll(`[data-muscle="${group}"]`).forEach(p => p.classList.toggle('is-hover', on));
        if (hoverLabel) hoverLabel.textContent = on ? `Filtrar por: ${name}` : defaultText;
      };

      el.addEventListener('mouseenter', () => highlightHover(true));
      el.addEventListener('mouseleave', () => highlightHover(false));
      el.addEventListener('click', () => onSelect(group));
      el.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(group);
        }
      });
    });
  }

  return { renderMuscleMap, bindInteractiveMap, LABELS };
})();
