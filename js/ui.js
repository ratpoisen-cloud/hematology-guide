// UI-слой: анимации и поведение элементов. Данные и расчёты не трогает.
const root = document.documentElement;
const $$ = (sel, ctx = document) => [...ctx.querySelectorAll(sel)];
const tick = () => { try { if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(8); } catch (_) {} };

// :active в iOS Safari срабатывает только при наличии touch-обработчика
document.addEventListener('touchstart', () => {}, { passive: true });

// Направление перехода: вглубь — справа, назад — слева
document.addEventListener('click', (e) => {
  root.classList.remove('is-typing');
  if (e.target.closest('.back-tile')) root.dataset.dir = 'back';
  else if (e.target.closest('.source-tile')) root.dataset.dir = 'fwd';
  else if (e.target.closest('.dock-btn, #brandHomeBtn')) delete root.dataset.dir;
  if (e.target.closest('.dock-btn, .segment-btn, .book-chip, .reader-icon-btn')) tick();
}, true);
// При наборе в поиске выдача обновляется мгновенно, без повторных анимаций
document.addEventListener('input', (e) => {
  if (e.target.type === 'search') root.classList.add('is-typing');
}, true);

// Скользящий индикатор для дока и сегментов
function slidingThumb(box) {
  const thumb = document.createElement('span');
  thumb.className = 'ui-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  box.classList.add('has-thumb');
  box.prepend(thumb);
  const move = () => {
    const el = box.querySelector(':scope > .active');
    if (!el || !el.offsetWidth) { thumb.style.setProperty('--w', '0px'); return; }
    // первое появление — без «прилёта» из угла
    const jump = !thumb.offsetWidth;
    if (jump) thumb.style.transition = 'none';
    thumb.style.setProperty('--x', `${el.offsetLeft}px`);
    thumb.style.setProperty('--y', `${el.offsetTop}px`);
    thumb.style.setProperty('--w', `${el.offsetWidth}px`);
    thumb.style.setProperty('--h', `${el.offsetHeight}px`);
    if (jump) { void thumb.offsetWidth; thumb.style.transition = ''; }
  };
  new MutationObserver(move).observe(box, { subtree: true, attributes: true, attributeFilter: ['class'] });
  new ResizeObserver(move).observe(box);
  move();
}
$$('.dock-inner, .segmented-control').forEach(slidingThumb);

// Выпадающие списки калькуляторов → крупные варианты (тексты те же, select остаётся источником значения)
$$('#calcView select.text-input').forEach((select) => {
  const group = document.createElement('div');
  group.className = 'ui-options';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', select.closest('.field-item, .four-t-group')?.querySelector('.field-label')?.textContent.trim() || '');
  const buttons = [...select.options].map((option, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ui-option';
    b.setAttribute('role', 'radio');
    b.textContent = option.textContent;
    b.addEventListener('click', () => choose(i));
    group.append(b);
    return b;
  });
  const sync = () => buttons.forEach((b, i) => {
    b.setAttribute('aria-checked', String(i === select.selectedIndex));
    b.tabIndex = i === select.selectedIndex ? 0 : -1;
  });
  function choose(i) {
    select.selectedIndex = i;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    sync();
    tick();
  }
  group.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (select.selectedIndex + step + buttons.length) % buttons.length;
    choose(next);
    buttons[next].focus();
  });
  select.classList.add('ui-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  select.after(group);
  sync();
});

// Поля калькуляторов: Enter → следующее поле, колесо мыши не меняет значение
$$('#calcView .panel-card').forEach((card) => {
  const inputs = $$('input[type="number"]', card);
  inputs.forEach((input, i) => {
    input.enterKeyHint = i < inputs.length - 1 ? 'next' : 'done';
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (inputs[i + 1]) inputs[i + 1].focus(); else input.blur();
    });
    input.addEventListener('wheel', () => input.blur(), { passive: true });
  });
});

// Плавающий результат над калькулятором (на всю ширину карточки), пока основная панель за пределами экрана
const header = document.getElementById('appHeader');
const calcView = document.getElementById('calcView');
const live = document.createElement('button');
live.type = 'button';
live.className = 'ui-live';
live.innerHTML = '<i aria-hidden="true"></i><small></small><b></b>';
const calcGrid = calcView?.querySelector('.calc-grid');
if (calcGrid) calcGrid.before(live);
else calcView?.prepend(live);

let liveRow = null;
let prevCard = null;
let lastHeight = window.innerHeight;
let queued = false;
function updateLive() {
  queued = false;
  header?.classList.toggle('is-scrolled', window.scrollY > 4);
  const single = calcView.style.display !== 'none' && calcView.querySelector('.calc-grid.calc-single');
  const card = single && $$('.panel-card', single).find((c) => c.style.display !== 'none');
  liveRow = card ? card.querySelector('.metric-display-row') : null;
  if (!liveRow) {
    prevCard = null;
    live.classList.remove('is-needed', 'show');
    return;
  }
  const top = header.offsetHeight;
  const bottom = window.innerHeight - 90;
  const box = liveRow.getBoundingClientRect();
  const visible = box.top >= top + 10 && box.bottom <= bottom + 10;
  if (card !== prevCard || window.innerHeight !== lastHeight) {
    prevCard = card;
    lastHeight = window.innerHeight;
    const needsBar = !visible || box.bottom > bottom + 10 || card.scrollHeight > (bottom - top);
    live.classList.toggle('is-needed', needsBar);
  }
  live.style.setProperty('--live-top', `${top + 8}px`);
  live.querySelector('small').textContent = liveRow.querySelector('.metric-caption').textContent;
  const numbers = $$('.metric-number', liveRow);
  live.querySelector('b').innerHTML = numbers[numbers.length - 1].innerHTML;
  live.style.setProperty('--dot', getComputedStyle(liveRow).getPropertyValue('--glow'));
  live.classList.toggle('show', !visible);
}
const queueLive = () => { if (!queued) { queued = true; requestAnimationFrame(updateLive); } };
window.addEventListener('scroll', queueLive, { passive: true });
window.addEventListener('resize', queueLive);
document.addEventListener('focusin', queueLive);
new MutationObserver(queueLive).observe(calcView, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style', 'class'] });
live.addEventListener('click', () => liveRow?.scrollIntoView({ behavior: 'smooth', block: 'center' }));

// Шторки: тап по фону, свайп вниз и Escape закрывают
$$('.reader-sheet').forEach((sheet) => {
  const card = sheet.querySelector('.reader-sheet-card');
  const close = sheet.querySelector('.btn-icon-close');
  const head = sheet.querySelector('.reader-sheet-head');
  sheet.addEventListener('click', (e) => { if (e.target === sheet) close.click(); });
  let startY = null;
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    startY = e.clientY;
    head.setPointerCapture(e.pointerId);
    card.style.transition = 'none';
  });
  head.addEventListener('pointermove', (e) => {
    if (startY !== null) card.style.transform = `translateY(${Math.max(0, e.clientY - startY)}px)`;
  });
  const end = (e) => {
    if (startY === null) return;
    const far = e.type === 'pointerup' && e.clientY - startY > 90;
    startY = null;
    card.style.transition = '';
    card.style.transform = '';
    if (far) close.click();
  };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
});

document.addEventListener('keydown', (e) => {
  if (document.body.classList.contains('reader-open')) return;
  if (e.key === 'Escape') document.querySelector('.reader-sheet.open .btn-icon-close')?.click();
  // «/» — сразу в поиск; Enter/Пробел открывают плитки-книги с клавиатуры
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if (e.key === '/' && !typing) {
    const input = $$('.search-input').find((el) => el.offsetParent);
    if (input) { e.preventDefault(); input.focus(); }
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('div.source-tile[role="button"]')) {
    e.preventDefault();
    e.target.click();
  }
});
