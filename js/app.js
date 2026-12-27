import { HematologySearchEngine } from './search-engine.js';
import { createReader } from './reader.js?v=127';
import { getAllNotes, deleteNote, saveCustomMaterial, exportNotesJSON } from './storage.js';
import {
  downloadBook,
  removeBookCache,
  cancelBookDownload,
  getAllOfflineSummaryMap,
  getBookEstimatedLabel,
  formatBytes,
  onOfflineStateChange,
} from './offline-books.js';
import {
  importCustomDocument,
  recognizeSavedPdf,
  loadCustomCatalogItems,
  deleteCustomMaterial,
  getAllCustomMaterials,
  formatFileSize,
  customMaterialToCatalogItems,
  detectFileFormat,
  getFormatBadgeLabel,
  inspectCustomFile,
} from './custom-materials.js?v=131';
import {
  searchMinzdravRegistry,
  fetchMinzdravPdfBlob,
  findDownloadedCr,
} from './minzdrav-api.js?v=114';

const searchEngine = new HematologySearchEngine();
let currentTab = 'home';
let activeCategory = 'all';
let activeBookFilter = 'all';
let navLevel = 'sources'; // sources | books | articles
let activeBookmarkSubtab = 'articles'; // articles | notes
let calcReturnContext = null; // { calcId } при переходе из калькулятора в поиск
let catalogData = [];
let bookmarks = JSON.parse(localStorage.getItem('gem_bookmarks') || '[]');
let offlineSummaryMap = new Map();
let reader = null;

// Онлайн-поиск по Рубрикатору КР Минздрава РФ (внутри поиска)
let crRequestId = 0;
let crSearchOnlineActive = false;
let crSearchOnlineQuery = '';
let crSearchOnlineTotal = 0;
let crSearchOnlineLoading = false;
let crSearchOnlineError = null;
let crSearchOnlineResults = [];
let crDownloadingIds = new Set();

// DOM Elements
const homeView = document.getElementById('homeView');
const appHeader = document.getElementById('appHeader');
const dockBar = document.getElementById('dockBar');
const brandHomeBtn = document.getElementById('brandHomeBtn');
const homeDateEl = document.getElementById('homeDate');
const homeWidgetsRow = document.getElementById('homeWidgetsRow');
const homeEditWidgetsBtn = document.getElementById('homeEditWidgetsBtn');
const homeWidgetSheet = document.getElementById('homeWidgetSheet');
const homeWidgetSheetClose = document.getElementById('homeWidgetSheetClose');
const homeWidgetSearch = document.getElementById('homeWidgetSearch');
const homeWidgetPickerList = document.getElementById('homeWidgetPickerList');
const searchInput = document.getElementById('searchInput');
const clearSearchBtn = document.getElementById('clearSearchBtn');
const bookFilterScroll = document.getElementById('bookFilterScroll');
const articlesList = document.getElementById('articlesList');
const itemCount = document.getElementById('itemCount');
const themeToggleBtn = document.getElementById('themeToggleBtn');
const homeThemeToggleBtn = document.getElementById('homeThemeToggleBtn');
const homeSearchBtn = document.getElementById('homeSearchBtn');
const headerBackBtn = document.getElementById('headerBackBtn');
let headerBackHandler = null;
function setHeaderBack(handler, label = 'Назад') {
  headerBackHandler = typeof handler === 'function' ? handler : null;
  if (!headerBackBtn) return;
  if (headerBackHandler) {
    headerBackBtn.style.display = 'inline-flex';
    headerBackBtn.title = label;
    headerBackBtn.setAttribute('aria-label', label);
  } else {
    headerBackBtn.style.display = 'none';
  }
}
headerBackBtn?.addEventListener('click', () => {
  if (headerBackHandler) headerBackHandler();
});
const dockButtons = document.querySelectorAll('.dock-btn');

// App Theme Switcher (Light / Dark)
const ICON_MOON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>`;
const ICON_SUN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="5"/><path stroke-linecap="round" d="M12 1v2m0 18v2M4.22 4.22l1.42 1.42m12.72 12.72l1.42 1.42M1 12h2m18 0h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>`;

function applyAppTheme(theme) {
  const isDark = theme === 'dark';
  if (isDark) {
    document.documentElement.setAttribute('data-theme', 'dark');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', isDark ? '#0f1014' : '#f4f5f8');

  // Динамическая адаптация иконок приложения (PWA / экран «Домой» / вкладка)
  const touchIconLink = document.querySelector('link[rel="apple-touch-icon"]');
  if (touchIconLink) {
    touchIconLink.href = isDark ? './icons/flat-apple-touch-icon-dark.png' : './icons/flat-apple-touch-icon.png';
  }
  const manifestLink = document.querySelector('link[rel="manifest"]');
  if (manifestLink) {
    manifestLink.href = isDark ? './manifest-dark.json' : './manifest.json';
  }

  [themeToggleBtn, homeThemeToggleBtn].forEach((btn) => {
    if (!btn) return;
    btn.innerHTML = isDark ? ICON_SUN : ICON_MOON;
    btn.setAttribute('aria-label', isDark ? 'Включить светлую тему' : 'Включить тёмную тему');
  });
}

applyAppTheme(localStorage.getItem('gem_app_theme') || 'light');
const toggleThemeHandler = () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  localStorage.setItem('gem_app_theme', next);
  applyAppTheme(next);
};
themeToggleBtn?.addEventListener('click', toggleThemeHandler);
homeThemeToggleBtn?.addEventListener('click', toggleThemeHandler);
const searchView = document.getElementById('searchView');
const calcView = document.getElementById('calcView');
const bookmarksView = document.getElementById('bookmarksView');
const searchContainer = document.querySelector('.search-container');
const navTitle = document.querySelector('.nav-title');
const bookmarksList = document.getElementById('bookmarksList');

// Service Worker Registration + мгновенное обновление при смене версии
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    let hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) {
        hadController = false;
        window.location.reload();
      }
    });
    // Let the first catalog download finish before the worker precaches it.
    await appReady;
    await catalogCacheReady;
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Порядок и человекочитаемые подписи источников для горизонтального фильтра
const BOOK_ORDER = [
  { id: 'all', short: 'Все разделы' },
  { id: 'my-materials', short: 'Мои материалы' },
  { id: 'cr-rf', short: 'Клинрекомендации РФ' },
  { id: 'emergency', short: 'Неотложные протоколы' },
  { id: 'tables-handbook', short: 'Справочник в таблицах' },
  { id: 'national-guide', short: 'Нац. руководство' },
  { id: 'algorithms', short: 'Алгоритмы НМИЦ · Том 2' },
  { id: 'algorithms-v1', short: 'Алгоритмы НМИЦ · Том 1' },
  { id: 'aster', short: 'Патофизиология Астер' },
  { id: 'yarilin-1', short: 'Ярилин · Часть 1' },
  { id: 'yarilin-2', short: 'Ярилин · Часть 2' },
  { id: 'basics', short: 'Основы гематологии' },
  { id: 'hematology-translation', short: 'Гематология (пер. с англ.)' },
  { id: 'devita', short: 'DeVita Cancer (EN)' },
];

function renderBookFilters() {
  if (!bookFilterScroll) return;

  const counts = { all: catalogData.length };
  catalogData.forEach(item => {
    const bid = item.source?.book_id;
    if (bid) {
      counts[bid] = (counts[bid] || 0) + 1;
    }
    if (item.targetSection && item.targetSection !== bid) {
      counts[item.targetSection] = (counts[item.targetSection] || 0) + 1;
    }
    if (item.isCustom) {
      counts['my-materials'] = (counts['my-materials'] || 0) + 1;
    }
  });

  const availableBooks = BOOK_ORDER.filter(b => (counts[b.id] || 0) > 0);

  bookFilterScroll.innerHTML = availableBooks.map(b => {
    const count = counts[b.id] || 0;
    const isActive = activeBookFilter === b.id;
    return `
      <button class="book-chip ${isActive ? 'active' : ''}" data-book-id="${b.id}" role="tab" aria-selected="${isActive}">
        <span>${b.short}</span>
        <span class="book-chip-count">${count}</span>
      </button>
    `;
  }).join('');

  bookFilterScroll.querySelectorAll('.book-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const bid = btn.getAttribute('data-book-id');
      setActiveBookFilter(bid);
    });
  });
}

function updateBookChipStates() {
  if (!bookFilterScroll) return;
  bookFilterScroll.querySelectorAll('.book-chip').forEach(btn => {
    const matches = btn.getAttribute('data-book-id') === activeBookFilter;
    btn.classList.toggle('active', matches);
    btn.setAttribute('aria-selected', matches ? 'true' : 'false');
  });
}

function setActiveBookFilter(bid) {
  activeBookFilter = bid;
  navLevel = bid === 'all' ? 'sources' : 'articles';
  updateBookChipStates();
  performSearch();
}

function setNavLevel(level) {
  navLevel = level;
  activeBookFilter = 'all';
  updateBookChipStates();
  performSearch();
}

function performSearch() {
  const query = searchInput.value.trim();

  const inRegistry = activeBookFilter === 'cr-rf';
  searchInput.placeholder = inRegistry ? 'Название рекомендации' : 'Диагноз, ген или схема';
  if (bookFilterScroll) {
    bookFilterScroll.style.display = (currentTab === 'search' && !inRegistry && query.length > 0) ? 'flex' : 'none';
  }

  // Навигация по разделам без поиска: разделы → учебники / мои материалы → статьи
  if (!query) {
    if (navLevel === 'sources') {
      renderSectionTiles();
      return;
    }
    if (navLevel === 'books') {
      renderBookTiles();
      return;
    }
    if (navLevel === 'my-materials') {
      renderMyMaterialsTiles();
      return;
    }
  }

  const articleResults = searchEngine.search(query, 'all', activeBookFilter);
  const calcResults = (query && activeBookFilter === 'all') ? searchCalculators(query) : [];
  renderResults(articleResults, Boolean(calcReturnContext) || activeBookFilter !== 'all' || navLevel !== 'sources', calcResults);
}

function searchCalculators(query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return calcCards().map((card, i) => calcMeta(card, i)).filter((m) => {
    const hay = `${m.title} ${m.label} ${m.group?.title || ''} ${m.group?.names || ''} ${m.group?.kind || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

// Data Fetch & Engine Init
async function init() {
  initHomeScreen();
  const launchTab = new URLSearchParams(window.location.search).get('tab');
  if (launchTab === 'sources') {
    navigateToTab('search', { navLevel: 'sources', bookFilter: 'all' });
  } else if (launchTab === 'calc' || launchTab === 'bookmarks') {
    navigateToTab(launchTab);
  } else {
    navigateToTab('home');
  }
  homeView?.classList.add('home-animate');
  try {
    const res = await fetch('./data/catalog.json');
    // Share the first response with the installing worker instead of downloading twice.
    if (res.ok && 'serviceWorker' in navigator && !navigator.serviceWorker.controller && 'caches' in window) {
      const copy = res.clone();
      catalogCacheReady = caches.open('gem-ref-v131')
        .then(cache => cache.put('./data/catalog.json', copy))
        .catch(() => {}); // The worker will retry if storage was unavailable.
    }
    catalogData = await res.json();
    try {
      const customItems = await loadCustomCatalogItems();
      if (customItems && customItems.length > 0) {
        catalogData = [...customItems, ...catalogData];
      }
    } catch (e) {
      console.warn('Custom materials error:', e);
    }
    searchEngine.loadData(catalogData);
    renderBookFilters();
    initCustomMaterialsModule();
    if (currentTab === 'home') renderHomeWidgets();
    if (currentTab === 'search') performSearch();
    if (currentTab === 'bookmarks') renderBookmarks();
  } catch (err) {
    console.error('Data load error:', err);
    articlesList.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 48px;">
      Не удалось загрузить базу данных.
    </div>`;
  }
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function sanitizeHref(url) {
  const clean = String(url || '').trim();
  if (/^(https?:|\/|#|mailto:)/i.test(clean)) return clean;
  return '#';
}

// Markdown formatting helper with link support & XSS prevention
function formatInlineMarkdown(text) {
  if (!text) return '';
  // 1. First escape raw HTML to stop any inline tags (<script>, <img onerror=...>)
  let res = escapeHtml(text);
  // 2. Markdown links: [Title](#id) or [Title](url) - sanitize href against javascript:
  res = res.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, label, href) => {
    const safe = sanitizeHref(href);
    return `<a href="${escapeHtml(safe)}" class="doc-link" data-internal-id="${escapeHtml(safe)}">${label}</a>`;
  });
  // 3. Bold & Italic & Code
  res = res.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
  res = res.replace(/\*(.*?)\*/g, '<em>$1</em>');
  res = res.replace(/`([^`]+)`/g, '<code>$1</code>');
  return res;
}

// Robust Line-by-Line Markdown Parser (tables, images, links, blockquotes)
function parseMarkdown(md) {
  if (!md) return '';
  const lines = md.split(/\r?\n/);
  const output = [];
  let inTable = false;
  let tableRows = [];

  const flushTable = () => {
    if (tableRows.length > 0) {
      let tableHtml = '<div class="table-scroll-container"><table>';
      tableRows.forEach((row, idx) => {
        if (row.every(cell => /^[-: ]+$/.test(cell))) return;
        const tag = idx === 0 ? 'th' : 'td';
        tableHtml += '<tr>' + row.map(cell => `<${tag}>${formatInlineMarkdown(cell)}</${tag}>`).join('') + '</tr>';
      });
      tableHtml += '</table></div>';
      output.push(tableHtml);
      tableRows = [];
    }
    inTable = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    // Табличная строка (начинается и заканчивается на |)
    if (line.startsWith('|') && line.endsWith('|') && line.length > 1) {
      inTable = true;
      const rawCells = line.slice(1, -1).split('|');
      tableRows.push(rawCells.map(c => c.trim()));
      continue;
    }

    if (inTable) {
      flushTable();
    }

    if (!line) {
      continue;
    }

    // Изображения: ![alt](url)
    const imgMatch = line.match(/^!\[(.*?)\]\((.*?)\)$/);
    if (imgMatch) {
      const alt = escapeHtml(imgMatch[1]);
      const src = escapeHtml(sanitizeHref(imgMatch[2]));
      const pageMatch = src.match(/p(\d{3})\.webp/);
      const pageAttr = pageMatch ? ` data-page="${parseInt(pageMatch[1], 10)}"` : '';
      output.push(`
        <figure class="article-figure">
          <img src="${src}" alt="${alt}" loading="lazy" class="zoomable-image" data-src="${src}" data-caption="${alt}"${pageAttr}>
          <figcaption class="figure-caption">${alt}</figcaption>
        </figure>
      `);
      continue;
    }

    // Заголовки
    if (line.startsWith('# ')) {
      output.push(`<h2>${formatInlineMarkdown(line.slice(2))}</h2>`);
      continue;
    }
    if (line.startsWith('## ')) {
      output.push(`<h3>${formatInlineMarkdown(line.slice(3))}</h3>`);
      continue;
    }
    if (line.startsWith('### ')) {
      output.push(`<h4>${formatInlineMarkdown(line.slice(4))}</h4>`);
      continue;
    }

    // Цитаты и врезки
    if (line.startsWith('> ')) {
      output.push(`<blockquote>${formatInlineMarkdown(line.slice(2))}</blockquote>`);
      continue;
    }

    // Списки
    if (line.startsWith('* ') || line.startsWith('- ')) {
      output.push(`<li>${formatInlineMarkdown(line.slice(2))}</li>`);
      continue;
    }

    // Обычные абзацы
    output.push(`<p>${formatInlineMarkdown(line)}</p>`);
  }

  if (inTable) {
    flushTable();
  }

  return output.join('\n');
}

function getTypeLabel(type) {
  if (type === 'nosology') return 'Нозология';
  if (type === 'protocol') return 'Протокол';
  if (type === 'criteria') return 'Критерии';
  if (type === 'toc') return 'Оглавление';
  if (type === 'visual') return 'Таблицы';
  return 'Раздел';
}

// Навигация по трём уровням: разделы → учебники → главы
const SOURCE_ICON_BOOK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"/></svg>`;
const SOURCE_ICON_DOC = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>`;
const SOURCE_ICON_STACK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"/></svg>`;
const SOURCE_ICON_SHIELD = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/></svg>`;

function pluralForm(n, forms) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

// Единое правило кнопки возврата: всегда на 1 уровень выше ("← В <родительский раздел>")
function getBackState() {
  if (calcReturnContext) return { label: '← В калькулятор', target: 'calc' };
  if (navLevel === 'my-materials') return { label: '← В источники', target: 'sources' };
  if (activeBookFilter === 'emergency' || activeBookFilter === 'my-materials' || activeBookFilter === 'cr-rf') return { label: '← В источники', target: 'sources' };
  if (activeBookFilter && activeBookFilter !== 'all') return { label: '← В учебники', target: 'books' };
  return { label: '← В источники', target: 'sources' };
}

function isTextbookItem(item) {
  return item.type === 'visual' || item.type === 'fb2' ||
    item.targetSection === 'books' || item.source?.book_id === 'custom-books';
}

function textbookId(item) {
  return item.isCustom ? (item.customId || item.id) : (item.source?.book_id || 'other');
}

function textbookChapterCount(item) {
  return item.pdf?.chapters?.length || 1;
}

function renderSectionTiles() {
  setHeaderBack(null);
  navTitle.textContent = 'Источники';
  const visualItems = catalogData.filter(isTextbookItem);
  const bookIds = new Set(visualItems.map(textbookId));
  const chapterCount = visualItems.reduce((count, item) => count + textbookChapterCount(item), 0);
  const emergencyItems = catalogData.filter(a => a.source?.book_id === 'emergency' || a.targetSection === 'emergency');
  const crRfItems = catalogData.filter(a => a.source?.book_id === 'cr-rf' || a.targetSection === 'cr-rf');
  const customItems = catalogData.filter(a => a.isCustom);

  const sections = [];

  // 1. Учебники
  if (bookIds.size) {
    sections.push({
      nav: 'books',
      kind: 'Раздел',
      title: 'Учебники',
      countText: `${bookIds.size} ${pluralForm(bookIds.size, ['учебник', 'учебника', 'учебников'])} · ${chapterCount} ${pluralForm(chapterCount, ['глава', 'главы', 'глав'])}`,
      icon: SOURCE_ICON_STACK,
    });
  }

  // 2. Неотложные протоколы
  if (emergencyItems.length) {
    sections.push({
      nav: 'filter',
      bookId: 'emergency',
      kind: 'Неотложные протоколы',
      title: 'Неотложные протоколы',
      countText: `${emergencyItems.length} ${pluralForm(emergencyItems.length, ['протокол', 'протокола', 'протоколов'])}`,
      icon: SOURCE_ICON_DOC,
    });
  }

  // 3. Клинические рекомендации РФ
  sections.push({
    nav: 'filter',
    bookId: 'cr-rf',
    kind: 'Минздрав России',
    title: 'Клинические рекомендации РФ',
    countText: crRfItems.length
      ? `${crRfItems.length} ${pluralForm(crRfItems.length, ['документ', 'документа', 'документов'])} · Официальный рубрикатор`
      : 'Официальный рубрикатор Минздрава РФ',
    icon: SOURCE_ICON_SHIELD,
  });

  // 4. Мои материалы (опускаем вниз в конец списка категорий)
  sections.push({
    nav: 'my-materials',
    bookId: 'my-materials',
    kind: 'Персональный раздел',
    title: 'Мои материалы',
    countText: customItems.length
      ? `${customItems.length} ${pluralForm(customItems.length, ['материал', 'материала', 'материалов'])}`
      : '0 материалов · Ваши загруженные книги и документы',
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" stroke-linejoin="round" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"/></svg>`,
  });

  itemCount.textContent = `${sections.length} ${pluralForm(sections.length, ['раздел', 'раздела', 'разделов'])}`;

  articlesList.innerHTML = sections.map((section, index) => `
    <button class="source-tile" data-nav="${section.nav}" data-book-id="${section.bookId || ''}" style="animation-delay: ${Math.min(index * 40, 200)}ms">
      <span class="source-tile-icon">${section.icon}</span>
      <span class="source-tile-body">
        <span class="source-tile-kind">${section.kind}</span>
        <span class="source-tile-title">${section.title}</span>
        <span class="source-tile-count">${section.countText}</span>
      </span>
      <span class="source-tile-arrow" aria-hidden="true">→</span>
    </button>
  `).join('');

  articlesList.querySelectorAll('.source-tile').forEach(tile => {
    tile.addEventListener('click', () => {
      const nav = tile.getAttribute('data-nav');
      if (nav === 'books') {
        setNavLevel('books');
      } else if (nav === 'my-materials') {
        setNavLevel('my-materials');
      } else {
        setActiveBookFilter(tile.getAttribute('data-book-id'));
      }
    });
  });
}

function openCustomBookChapters(bookTitle, items, onBack, backLabel) {
  const chapters = items.flatMap((item) => {
    if (item.pdf?.chapters?.length) {
      return item.pdf.chapters.map((chapter, index) => ({
        item,
        title: chapter.title || `Глава ${index + 1}`,
        start: Number(chapter.start) || 1,
        end: Number(chapter.end) || Number(chapter.start) || 1,
        targetPage: Number(chapter.start) || 1,
      }));
    }
    return [{
      item,
      title: item.title,
      start: item.pdf?.start || 1,
      end: item.pdf?.end || item.pages,
      targetPage: null,
    }];
  });
  navTitle.textContent = bookTitle;
  itemCount.textContent = `${chapters.length} ${pluralForm(chapters.length, ['глава', 'главы', 'глав'])}`;
  setHeaderBack(onBack, backLabel);

  articlesList.innerHTML = chapters.map((chapter, index) => `
    <button type="button" class="source-tile" data-custom-chapter-index="${index}" style="animation-delay: ${Math.min(index * 20, 200)}ms">
      <span class="source-tile-icon" style="color: var(--accent); background: rgba(0, 113, 227, 0.08); font-size: 0.72rem; font-weight: 800;">${index + 1}</span>
      <span class="source-tile-body">
        <span class="source-tile-title">${escapeHtml(chapter.title)}</span>
        <span class="source-tile-count">стр. ${chapter.start}–${chapter.end}</span>
      </span>
      <span class="source-tile-arrow" aria-hidden="true">→</span>
    </button>
  `).join('');

  articlesList.querySelectorAll('[data-custom-chapter-index]').forEach(tile => {
    tile.addEventListener('click', () => {
      const chapter = chapters[Number(tile.dataset.customChapterIndex)];
      if (chapter) reader?.open(chapter.item, chapter.targetPage);
    });
  });
}

// Интерфейс «Мои материалы» в едином стиле учебников
let importInProgress = false;
let recognizingPdfId = null;

function showUploadProgress(title) {
  const indicators = Array.from(document.querySelectorAll('#homeView .home-top-actions, #appHeader .header-right'), (host) => {
    const indicator = document.createElement('div');
    indicator.className = 'upload-indicator';
    indicator.innerHTML = `
      <progress max="100" value="0"></progress>
      <span aria-hidden="true">0%</span>
    `;
    host.prepend(indicator);
    return indicator;
  });

  return {
    update({ percent, stage }) {
      for (const indicator of indicators) {
        indicator.title = `${title}: ${stage}`;
        const progress = indicator.querySelector('progress');
        progress.value = percent;
        progress.setAttribute('aria-label', `${title}: ${stage}`);
        indicator.querySelector('span').textContent = `${percent}%`;
      }
    },
    close() {
      for (const indicator of indicators) indicator.remove();
    },
  };
}

async function recognizeMaterial(id, title, button) {
  if (importInProgress || recognizingPdfId) {
    showToast('Дождитесь окончания текущей обработки');
    return;
  }
  recognizingPdfId = id;
  button.disabled = true;
  button.textContent = 'Распознавание…';
  const indicator = showUploadProgress(title);
  try {
    const record = await recognizeSavedPdf(id, (progress) => indicator.update(progress));
    if (!record) return;
    const items = customMaterialToCatalogItems(record);
    catalogData = catalogData.flatMap((item) => item.id === id ? items : item);
    searchEngine.loadData(catalogData);
    renderBookFilters();
    if (currentTab === 'search' && navLevel === 'my-materials') renderMyMaterialsTiles();
    showToast('PDF добавлен в полнотекстовый поиск');
  } catch (err) {
    showToast(err.message);
  } finally {
    indicator.close();
    recognizingPdfId = null;
    for (const action of articlesList.querySelectorAll('[data-recognize-custom]')) {
      if (action.dataset.recognizeCustom !== id) continue;
      action.disabled = false;
      action.textContent = 'Распознать и добавить в поиск';
    }
  }
}

async function renderMyMaterialsTiles() {
  navTitle.textContent = 'Мои материалы';
  const customItems = catalogData.filter(a => a.isCustom);

  const groupedMap = new Map();
  customItems.forEach(item => {
    const cid = item.customId || item.id;
    if (!groupedMap.has(cid)) groupedMap.set(cid, []);
    groupedMap.get(cid).push(item);
  });
  const groups = Array.from(groupedMap.entries()).map(([customId, items]) => ({ customId, items }));
  itemCount.textContent = `${groups.length} ${pluralForm(groups.length, ['материал', 'материала', 'материалов'])}`;

  const toolbarHtml = `
    <div class="book-chapter-toolbar">
      <button type="button" class="materials-upload-pill" id="myMaterialsAddBtn" style="margin-left: auto;">
        <svg viewBox="0 0 20 20" fill="currentColor" width="16" height="16" aria-hidden="true"><path fill-rule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clip-rule="evenodd"/></svg>
        <span>Загрузить</span>
      </button>
    </div>
  `;

  setHeaderBack(() => setNavLevel('sources'), '← В источники');

  if (!groups.length) {
    articlesList.innerHTML = toolbarHtml + `
      <div style="grid-column: 1/-1; text-align: center; padding: 60px 20px; color: var(--text-muted);">
        <p style="font-size: 0.95rem; font-weight: 500;">В «Моих материалах» пока нет файлов</p>
        <p style="font-size: 0.8rem; margin-top: 4px;">Загрузите PDF, FB2, Markdown или TXT для чтения без интернета</p>
        <button type="button" class="btn-primary-action" id="emptyUploadBtn" style="margin-top: 14px; max-width: 220px; display: inline-block;">+ Загрузить материал</button>
      </div>
    `;
    document.getElementById('backToSectionsBtn')?.addEventListener('click', () => setNavLevel('sources'));
    const openSheet = () => {
      renderCustomMaterialsList();
      document.getElementById('customUploadSheet')?.classList.add('open');
    };
    document.getElementById('myMaterialsAddBtn')?.addEventListener('click', openSheet);
    document.getElementById('emptyUploadBtn')?.addEventListener('click', openSheet);
    return;
  }

  articlesList.innerHTML = toolbarHtml + groups.map((g, index) => {
    const item = g.items[0];
    const chaptersCount = g.items.length;
    const displayTitle = chaptersCount > 1 ? (item.source?.book_title || item.title) : item.title;
    const fmtBadge = getFormatBadgeLabel(item.format || 'pdf');
    const rawThumb = item.customThumbnail || item.thumbnail;
    const safeThumb = (typeof rawThumb === 'string' && rawThumb.startsWith('data:image/')) ? rawThumb : '';
    const cover = safeThumb
      ? `<span class="source-tile-cover"><img src="${escapeHtml(safeThumb)}" alt="Обложка" loading="lazy"></span>`
      : `<span class="source-tile-icon" style="color: var(--accent); background: rgba(0, 113, 227, 0.08); font-size: 0.72rem; font-weight: 800;">${fmtBadge}</span>`;

    const pages = chaptersCount > 1
      ? (Number(item.source?.pages) || Number(item.pages) || 1)
      : (Number(item.pages) || Number(item.pdf?.pages) || Number(item.source?.pages) || 1);
    const pagesText = `${pages} ${pluralForm(pages, ['страница', 'страницы', 'страниц'])}`;
    const chaptersPart = chaptersCount > 1 ? `${chaptersCount} ${pluralForm(chaptersCount, ['глава', 'главы', 'глав'])} · ` : '';
    const sizeText = formatFileSize(item.fileSize || item.size || 0);

    return `
      <div class="source-tile source-tile--book" data-custom-group="${g.customId}" role="button" tabindex="0" style="animation-delay: ${Math.min(index * 40, 200)}ms">
        ${cover}
        <span class="source-tile-body">
          <span class="source-tile-kind">${fmtBadge} · ${escapeHtml(item.category || 'Документ')}</span>
          <span class="source-tile-title source-tile-title--book">${escapeHtml(displayTitle)}</span>
          <span class="source-tile-count">${chaptersPart}${pagesText} · ${sizeText}</span>
          <span class="source-tile-actions-row">
            ${item.needsPdfIndex ? `
              <button type="button" class="book-download-btn" data-recognize-custom="${g.customId}"
                ${recognizingPdfId === g.customId ? 'disabled' : ''}>
                ${recognizingPdfId === g.customId ? 'Распознавание…' : 'Распознать и добавить в поиск'}
              </button>
            ` : ''}
            <button type="button" class="book-delete-btn" data-delete-custom="${g.customId}" title="Удалить из справочника">
              <svg viewBox="0 0 20 20" fill="currentColor" width="14" height="14" aria-hidden="true"><path fill-rule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clip-rule="evenodd"/></svg>
              <span>Удалить</span>
            </button>
          </span>
        </span>
        <span class="source-tile-arrow" aria-hidden="true">→</span>
      </div>
    `;
  }).join('');

  document.getElementById('backToSectionsBtn')?.addEventListener('click', () => setNavLevel('sources'));
  document.getElementById('myMaterialsAddBtn')?.addEventListener('click', () => {
    renderCustomMaterialsList();
    document.getElementById('customUploadSheet')?.classList.add('open');
  });

  articlesList.querySelectorAll('.source-tile[data-custom-group]').forEach(tile => {
    tile.addEventListener('click', () => {
      const cid = tile.getAttribute('data-custom-group');
      const g = groups.find(x => x.customId === cid);
      if (!g) return;
      if (g.items.length > 1) {
        const title = g.items[0].source?.book_title || g.items[0].title;
        openCustomBookChapters(title, g.items, renderMyMaterialsTiles, '← В Мои материалы');
      } else if (g.items[0] && reader) {
        reader.open(g.items[0]);
      }
    });
  });

  articlesList.querySelectorAll('[data-recognize-custom]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const group = groups.find(({ customId }) => customId === button.dataset.recognizeCustom);
      if (group) recognizeMaterial(group.customId, group.items[0].title, button);
    });
  });

  articlesList.querySelectorAll('[data-delete-custom]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-delete-custom');
      const ok = confirm('Удалить этот документ из локального хранилища?');
      if (!ok) return;
      await deleteCustomMaterial(id);
      catalogData = catalogData.filter(a => a.id !== id && a.customId !== id);
      searchEngine.loadData(catalogData);
      renderBookFilters();
      renderMyMaterialsTiles();
      showToast('Документ удален');
    });
  });
}

function renderDownloadButtonHtml(bookId, pagesCount = 0) {
  const state = offlineSummaryMap.get(bookId) || { status: 'none' };
  if (state.status === 'downloading') {
    const pct = state.percent || 0;
    const r = 8;
    const c = 2 * Math.PI * r;
    const offset = c - (pct / 100) * c;
    return `
      <button type="button" class="book-download-btn is-downloading" data-download-book="${bookId}" title="Отменить загрузку">
        <svg class="dl-ring" viewBox="0 0 20 20"><circle class="dl-ring-bg" cx="10" cy="10" r="${r}"/><circle class="dl-ring-fg" cx="10" cy="10" r="${r}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"/></svg>
        <span>${pct}% · ✕</span>
      </button>
    `;
  }
  if (state.status === 'ready') {
    const sizeText = state.bytes ? formatBytes(state.bytes) : 'Офлайн';
    return `
      <button type="button" class="book-download-btn is-ready" data-download-book="${bookId}" title="Удалить из офлайн-кэша">
        <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd"/></svg>
        <span>Офлайн · ${sizeText}</span>
      </button>
    `;
  }
  const est = getBookEstimatedLabel(bookId, pagesCount, catalogData);
  return `
    <button type="button" class="book-download-btn" data-download-book="${bookId}" title="Скачать учебник для чтения без интернета">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3"/></svg>
      <span>Скачать (${est})</span>
    </button>
  `;
}

function handleDownloadClick(bookId) {
  const state = offlineSummaryMap.get(bookId) || { status: 'none' };
  if (state.status === 'downloading') {
    cancelBookDownload(bookId);
    return;
  }
  if (state.status === 'ready') {
    if (confirm('Удалить скачанную книгу из офлайн-памяти устройства?')) {
      removeBookCache(bookId);
    }
    return;
  }
  downloadBook(bookId, catalogData).catch((err) => {
    alert(`Ошибка загрузки: ${err.message}`);
  });
}

onOfflineStateChange((bookId, state) => {
  offlineSummaryMap.set(bookId, state);
  document.querySelectorAll(`[data-download-book="${bookId}"]`).forEach((btn) => {
    const pages = Number(btn.getAttribute('data-book-pages')) || 0;
    const tmp = document.createElement('div');
    tmp.innerHTML = renderDownloadButtonHtml(bookId, pages).trim();
    const newBtn = tmp.firstElementChild;
    newBtn.setAttribute('data-book-pages', String(pages));
    newBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      handleDownloadClick(bookId);
    });
    btn.replaceWith(newBtn);
  });
});

async function renderBookTiles() {
  navTitle.textContent = 'Учебники';
  offlineSummaryMap = await getAllOfflineSummaryMap();
  const groups = new Map();
  catalogData.filter(isTextbookItem).forEach(item => {
    const id = textbookId(item);
    if (!groups.has(id)) {
      groups.set(id, {
        id,
        isCustom: item.isCustom,
        items: [],
        title: item.isCustom ? (item.pdf?.isSlice ? (item.source?.book_title || item.title) : item.title) : (item.source?.book_tile_title || item.source?.book || item.source?.book_short || id),
        cover: item.customThumbnail || item.source?.book_cover || null,
        chapters: 0,
        pages: 0,
      });
    }
    const book = groups.get(id);
    if (book.isCustom) book.items.push(item);
    book.chapters += textbookChapterCount(item);
    if (item.isCustom && item.pdf?.isSlice && Number(item.source?.pages) > 0) {
      book.pages = Number(item.source.pages);
    } else {
      book.pages += Number(item.pages || item.pdf?.pages || item.search_pages?.length) || 0;
    }
  });

  const books = [...groups.values()];
  itemCount.textContent = `${books.length} ${pluralForm(books.length, ['учебник', 'учебника', 'учебников'])}`;

  articlesList.innerHTML = books.map((book, index) => {
    const cover = book.cover
      ? `<span class="source-tile-cover"><img src="${book.cover}" alt="Обложка учебника" loading="lazy"></span>`
      : `<span class="source-tile-icon">${SOURCE_ICON_BOOK}</span>`;

    return `
    <div class="source-tile source-tile--book" data-book-id="${book.id}" role="button" tabindex="0" style="animation-delay: ${Math.min(index * 40, 200)}ms">
      ${cover}
      <span class="source-tile-body">
        <span class="source-tile-kind">${book.isCustom ? 'Пользовательский материал' : 'Учебник'}</span>
        <span class="source-tile-title source-tile-title--book">${escapeHtml(book.title)}</span>
        <span class="source-tile-count">${book.chapters} ${pluralForm(book.chapters, ['глава', 'главы', 'глав'])}${book.pages ? ` · ${book.pages} стр.` : ''}</span>
        ${book.isCustom ? '' : `<span class="source-tile-actions-row">${renderDownloadButtonHtml(book.id, book.pages)}</span>`}
      </span>
      <span class="source-tile-arrow" aria-hidden="true">→</span>
    </div>
  `;
  }).join('');

  setHeaderBack(() => setNavLevel('sources'), '← В источники');

  articlesList.querySelectorAll('.source-tile').forEach(tile => {
    tile.addEventListener('click', () => {
      const bookId = tile.getAttribute('data-book-id');
      const book = groups.get(bookId);
      if (book?.isCustom) {
        if (book.chapters > 1 || book.items[0]?.pdf?.chapters?.length) {
          openCustomBookChapters(book.title, book.items, renderBookTiles, '← В учебники');
        } else if (book.items[0]) {
          reader?.open(book.items[0]);
        }
        return;
      }
      setActiveBookFilter(bookId);
    });
  });
  articlesList.querySelectorAll('[data-download-book]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      handleDownloadClick(btn.getAttribute('data-download-book'));
    });
  });
}

// === Онлайн-поиск по реестру КР Минздрава РФ ===

async function loadOnlineCrForSearch(query) {
  const cleanQ = (query || '').trim();
  if (!cleanQ) return;

  const requestId = ++crRequestId;
  const stillCurrent = () => requestId === crRequestId && crSearchOnlineActive &&
    currentTab === 'search' && searchInput.value.trim() === cleanQ;
  crSearchOnlineActive = true;
  crSearchOnlineTotal = 0;
  crSearchOnlineQuery = cleanQ;
  crSearchOnlineLoading = true;
  crSearchOnlineError = null;
  crSearchOnlineResults = [];
  performSearch();

  try {
    const res = await searchMinzdravRegistry({
      query: cleanQ,
      page: 1,
      pageSize: 20,
    });
    if (!stillCurrent()) return;
    crSearchOnlineTotal = res.total;
    crSearchOnlineResults = res.items;
  } catch (err) {
    if (!stillCurrent()) return;
    crSearchOnlineError = err.message || 'Не удалось связаться с реестром Минздрава';
  } finally {
    if (stillCurrent()) {
      crSearchOnlineLoading = false;
      performSearch();
    }
  }
}

async function handleDownloadCrPdf(codeVersion, title, year) {
  if (crDownloadingIds.has(codeVersion)) return;
  crDownloadingIds.add(codeVersion);
  performSearch();
  showToast(`Загрузка официального PDF «${title}»…`);

  try {
    const blob = await fetchMinzdravPdfBlob(codeVersion);
    const fileName = `КР_${codeVersion}.pdf`;
    const file = new File([blob], fileName, { type: 'application/pdf' });

    const rec = await importCustomDocument({
      file,
      title: title || `КР № ${codeVersion}`,
      category: 'КР Минздрава РФ',
      section: 'cr-rf',
    });

    rec.codeVersion = codeVersion;
    await saveCustomMaterial(rec);

    const catItems = customMaterialToCatalogItems(rec);
    catItems.forEach((it) => { it.codeVersion = codeVersion; });
    catalogData.unshift(...catItems);
    searchEngine.loadData(catalogData);
    renderBookFilters();

    showToast(`✓ Рекомендация «${title}» сохранена в ридер!`);

    if (reader && catItems[0]) {
      reader.open(catItems[0]);
    }
  } catch (err) {
    console.error('Ошибка скачивания КР:', err);
    alert('Не удалось скачать документ: ' + err.message);
  } finally {
    crDownloadingIds.delete(codeVersion);
    performSearch();
  }
}

function renderOnlineBlockHtml(query) {
  if (!crSearchOnlineActive || crSearchOnlineQuery !== query) return '';

  let bodyHtml = '';
  if (crSearchOnlineLoading) {
    bodyHtml = `
      <div class="cr-state-box">
        <div class="cr-spinner"></div>
        <div class="cr-state-title">Поиск в реестре Минздрава РФ…</div>
        <div class="cr-state-desc">Ищем утвержденные клинические рекомендации по запросу «${escapeHtml(query)}» на сервере Минздрава (cr.minzdrav.gov.ru)</div>
      </div>
    `;
  } else if (crSearchOnlineError) {
    bodyHtml = `
      <div class="cr-state-box">
        <div class="cr-state-title">Реестр временно недоступен</div>
        <div class="cr-state-desc">${escapeHtml(crSearchOnlineError)}</div>
        <button type="button" class="cr-retry-btn" id="crOnlineRetryBtn">Повторить попытку</button>
        <a class="cr-portal-link" href="https://cr.minzdrav.gov.ru/" target="_blank" rel="noopener noreferrer">Открыть рубрикатор ↗</a>
      </div>
    `;
  } else if (!crSearchOnlineResults.length) {
    bodyHtml = `
      <div class="cr-state-box">
        <div class="cr-state-title">Рекомендаций не найдено</div>
        <div class="cr-state-desc">По запросу «${escapeHtml(query)}» в официальном реестре Минздрава РФ ничего не найдено. Попробуйте сформулировать запрос иначе (например, по нозологии или коду МКБ).</div>
      </div>
    `;
  } else {
    const cards = crSearchOnlineResults.map((item, index) => {
      const downloaded = findDownloadedCr(item.codeVersion, item.title, catalogData);
      const isDownloading = crDownloadingIds.has(item.codeVersion);

      const actionBtn = downloaded
        ? `<button type="button" class="cr-card-btn cr-card-btn-read" data-open-custom-id="${downloaded.id}" title="Открыть документ в ридере">
             <svg viewBox="0 0 20 20" fill="currentColor" width="13" height="13"><path fill-rule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clip-rule="evenodd"/></svg>
             <span>В ридере ✓</span>
           </button>`
        : `<button type="button" class="cr-card-btn cr-card-btn-download ${isDownloading ? 'loading' : ''}" data-download-cr="${item.codeVersion}" data-cr-title="${escapeHtml(item.title)}" data-cr-year="${item.year}" title="Скачать PDF Минздрава и открыть в ридере">
             ${isDownloading ? '<span class="cr-spinner" style="width:12px;height:12px;border-width:2px;margin-right:4px;"></span> Загрузка…' : '<svg viewBox="0 0 20 20" fill="currentColor" width="13" height="13"><path fill-rule="evenodd" d="M10 3a1 1 0 011 1v7.586l2.293-2.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 111.414-1.414L9 11.586V4a1 1 0 011-1z" clip-rule="evenodd"/><path d="M4 17a1 1 0 011-1h10a1 1 0 110 2H5a1 1 0 01-1-1z"/></svg> <span>В ридер</span>'}
           </button>`;

      const portalBtn = `<a href="${sanitizeHref(item.webUrl)}" target="_blank" rel="noopener noreferrer" class="cr-card-btn cr-card-btn-link" title="Открыть на официальном портале Минздрава">Портал ↗</a>`;
      const mkbPills = item.mkbCodes.slice(0, 3).map(c => `<span class="tag-pill">${escapeHtml(c)}</span>`).join('');
      const devText = item.developers.length ? escapeHtml(item.developers[0]) : '';

      return `
        <article class="card-tile" style="animation-delay: ${Math.min(index * 20, 160)}ms">
          <div>
            <div class="card-meta-bar">
              <span class="card-source-tag">КР № ${escapeHtml(item.codeVersion)}${item.year ? ' · ' + item.year + ' г.' : ''}</span>
              <span class="card-page-meta">${escapeHtml(item.ageCategory)}</span>
            </div>
            <h2 class="card-title">${escapeHtml(item.title)}</h2>
            ${devText ? `<p class="card-snippet" style="font-size: 0.8rem; color: var(--text-muted); margin-top: 4px;">${devText}</p>` : ''}
            <div class="cr-card-actions">
              ${actionBtn}
              ${portalBtn}
            </div>
          </div>
          <div class="card-footer-tags">
            <span class="tag-pill" style="color: var(--accent); font-weight: 600;">Минздрав РФ</span>
            ${mkbPills}
          </div>
        </article>
      `;
    }).join('');

    bodyHtml = `<div class="cr-online-grid">${cards}</div>`;
  }

  const countLabel = crSearchOnlineLoading
    ? 'поиск…'
    : `${crSearchOnlineTotal} ${pluralForm(crSearchOnlineTotal, ['рекомендация', 'рекомендации', 'рекомендаций'])}`;

  return `
    <div class="cr-online-block" id="crOnlineBlock" aria-live="polite">
      <div class="cr-online-head">
        <div class="cr-online-title-wrap">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" style="color: var(--accent);"><path d="M12 2L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-3z"/></svg>
          <h3 class="cr-online-title">КР Минздрава · «${escapeHtml(query)}»</h3>
          ${crSearchOnlineError || crSearchOnlineLoading ? '' : `<span class="cr-online-count">${countLabel}</span>`}
        </div>
        <button type="button" class="cr-online-close-btn" id="crOnlineCloseBtn" aria-label="Скрыть" title="Скрыть результаты Минздрава">✕</button>
      </div>
      ${bodyHtml}
    </div>
  `;
}

// Render Results Grid
function renderResults(results, showBack = false, calcResults = []) {
  const query = searchInput.value.trim();

  if (!query) {
    if (activeBookFilter === 'cr-rf') {
      navTitle.textContent = 'Поиск по КР';
    } else if (activeBookFilter === 'emergency') {
      navTitle.textContent = 'Неотложные протоколы';
    } else if (activeBookFilter && activeBookFilter !== 'all') {
      const match = catalogData.find(a => (a.source?.book_id || a.id) === activeBookFilter);
      navTitle.textContent = match?.source?.book_short || match?.source?.book || match?.title || 'Учебник';
    } else {
      navTitle.textContent = 'Источники';
    }
  } else {
    navTitle.textContent = activeBookFilter === 'cr-rf' ? 'Поиск по КР' : 'Результаты поиска';
  }

  const back = getBackState();
  const showBookDl = showBack && activeBookFilter && activeBookFilter !== 'all' && activeBookFilter !== 'emergency' && activeBookFilter !== 'my-materials' && activeBookFilter !== 'cr-rf';
  const backTile = showBookDl
    ? `<div class="book-chapter-toolbar">
        ${renderDownloadButtonHtml(activeBookFilter)}
      </div>`
    : '';

  const isCrRf = activeBookFilter === 'cr-rf';
  const crBannerHtml = isCrRf && !query ? `
    <div class="cr-official-banner">
      <div class="cr-banner-badge">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M12 2L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-3zm0 10.99h7c-.53 4.12-3.28 7.79-7 8.94V12H5V6.3l7-2.33v8.02z"/></svg>
        <span>Минздрав России · Рубрикатор КР</span>
      </div>
      <h3 class="cr-banner-title">Клинические рекомендации РФ</h3>
      <p class="cr-banner-desc">Введите название или часть названия в строке поиска. Сохранённые документы доступны без сети. Для поиска в реестре нажмите Enter или кнопку поиска Минздрава.</p>
      <div class="cr-banner-actions">
        <a href="https://cr.minzdrav.gov.ru/" target="_blank" rel="noopener noreferrer" class="cr-btn-portal">
          <span>Рубрикатор Минздрава</span>
          <svg width="12" height="12" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M5.22 14.78a.75.75 0 001.06 0l7.22-7.22v5.69a.75.75 0 001.5 0v-7.5a.75.75 0 00-.75-.75h-7.5a.75.75 0 000 1.5h5.69l-7.22 7.22a.75.75 0 000 1.06z" clip-rule="evenodd"/></svg>
        </a>
      </div>
    </div>
  ` : '';

  const bindBack = () => {
    if (!showBack) {
      setHeaderBack(null);
    } else {
      setHeaderBack(() => {
        if (back.target === 'calc' && calcReturnContext) {
          const returnCalcId = calcReturnContext.calcId;
          calcReturnContext = null;
          searchInput.value = '';
          clearSearchBtn.style.display = 'none';
          const calcDock = document.querySelector('.dock-btn[data-tab="calc"]');
          if (calcDock) calcDock.click();
          activeCalcId = returnCalcId;
          renderCalcGroups();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } else if (back.target === 'books') {
          setNavLevel('books');
        } else {
          setActiveBookFilter('all');
        }
      }, back.label);
    }
    articlesList.querySelectorAll('[data-download-book]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleDownloadClick(btn.getAttribute('data-download-book'));
      });
    });
  };

  const bindCrOnlineHandlers = () => {
    document.getElementById('crSearchOnlineTrigger')?.addEventListener('click', () => {
      loadOnlineCrForSearch(query);
    });

    document.getElementById('crOnlineCloseBtn')?.addEventListener('click', () => {
      crSearchOnlineActive = false;
      performSearch();
    });

    document.getElementById('crOnlineRetryBtn')?.addEventListener('click', () => {
      loadOnlineCrForSearch(query);
    });

    articlesList.querySelectorAll('[data-download-cr]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const code = btn.getAttribute('data-download-cr');
        const title = btn.getAttribute('data-cr-title');
        const year = btn.getAttribute('data-cr-year');
        handleDownloadCrPdf(code, title, year);
      });
    });

    articlesList.querySelectorAll('[data-open-custom-id]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const customId = btn.getAttribute('data-open-custom-id');
        const item = catalogData.find(a => a.id === customId);
        if (item && reader) {
          reader.open(item);
        }
      });
    });
  };

  const totalCount = (results?.length || 0) + (calcResults?.length || 0);

  // Если ничего не найдено в локальной базе
  if (totalCount === 0) {
    itemCount.textContent = '0 записей';
    const isMyMaterials = activeBookFilter === 'my-materials';

    let emptyContent = '';
    if (isCrRf) {
      itemCount.textContent = '';
      if (query) {
        emptyContent = crSearchOnlineActive ? renderOnlineBlockHtml(query) : `
          <div class="cr-state-box cr-start">
            <div class="cr-state-title">В сохранённых КР совпадений нет</div>
            <button type="button" class="btn-primary-action" id="crSearchOnlineTrigger">Искать в реестре Минздрава</button>
          </div>`;
      }
    } else if (isMyMaterials) {
      emptyContent = `
        <div style="grid-column: 1/-1; text-align: center; padding: 60px 20px; color: var(--text-muted);">
          <p style="font-size: 0.95rem; font-weight: 500;">В разделе «Мои материалы» пока нет файлов</p>
          <p style="font-size: 0.8rem; margin-top: 4px;">Загрузите PDF, FB2, Markdown или TXT для оффлайн-доступа</p>
          <button type="button" class="btn-primary-action" id="emptyUploadBtn" style="margin-top: 14px; max-width: 220px; display: inline-block;">+ Загрузить материал</button>
        </div>
      `;
    } else if (query) {
      // Предлагаем поиск в реестре КР Минздрава прямо в пустом состоянии
      const onlineBlockHtml = renderOnlineBlockHtml(query);
      emptyContent = `
        ${onlineBlockHtml}
        ${!crSearchOnlineActive ? `
          <div style="grid-column: 1/-1; text-align: center; padding: 48px 20px; color: var(--text-muted);">
            <p style="font-size: 1rem; font-weight: 600; color: var(--text-primary);">Ничего не найдено в локальном справочнике</p>
            <p style="font-size: 0.85rem; margin-top: 6px; max-width: 440px; margin-inline: auto;">Попробуйте найти клиническую рекомендацию по запросу «${escapeHtml(query)}» в официальном реестре Минздрава РФ.</p>
            <button type="button" class="btn-primary-action" id="crSearchOnlineTrigger" style="margin-top: 16px; display: inline-flex; align-items: center; gap: 8px;">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 2L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-3z"/></svg>
              <span>Искать «${escapeHtml(query)}» в базе Минздрава</span>
            </button>
          </div>
        ` : ''}
      `;
    } else {
      emptyContent = `
        <div style="grid-column: 1/-1; text-align: center; padding: 60px 20px; color: var(--text-muted);">
          <p style="font-size: 0.95rem; font-weight: 500;">Ничего не найдено</p>
          <p style="font-size: 0.8rem; margin-top: 4px;">Попробуйте выбрать другой источник или поисковый запрос</p>
        </div>
      `;
    }

    articlesList.innerHTML = backTile + crBannerHtml + emptyContent;
    bindBack();
    bindCrOnlineHandlers();
    document.getElementById('emptyUploadBtn')?.addEventListener('click', () => {
      const sheet = document.getElementById('customUploadSheet');
      if (sheet) {
        renderCustomMaterialsList();
        sheet.classList.add('open');
      }
    });
    return;
  }

  itemCount.textContent = `${totalCount} ${pluralForm(totalCount, ['запись', 'записи', 'записей'])}`;

  // Кнопка поиска в Минздраве над результатами, если есть поисковый запрос
  const searchAddonHtml = (query && !crSearchOnlineActive) ? `
    <div class="cr-search-addon">
      <button type="button" class="cr-search-online-btn" id="crSearchOnlineTrigger">
        <span class="cr-search-online-btn-left">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
          <span>Искать «${escapeHtml(query)}» в реестре КР Минздрава РФ</span>
        </span>
        <span class="cr-addon-badge">КР</span>
      </button>
    </div>
  ` : '';

  const onlineBlockHtml = (query && crSearchOnlineActive) ? renderOnlineBlockHtml(query) : '';

  const calcCardsHtml = (calcResults || []).map((m, index) => `
    <article class="card-tile card-tile--calc" data-search-calc="${m.id}" style="animation-delay: ${Math.min(index * 25, 160)}ms">
      <div>
        <div class="card-meta-bar">
          <span class="card-source-tag">Калькулятор · ${escapeHtml(m.group?.title || '')}</span>
          <span class="card-page-meta">${escapeHtml(m.label)}</span>
        </div>
        <h2 class="card-title">${escapeHtml(m.title)}</h2>
      </div>
    </article>
  `).join('');

  articlesList.innerHTML = backTile + crBannerHtml + searchAddonHtml + onlineBlockHtml + calcCardsHtml + results.map(({ item, page, snippet }, index) => {
    const bookTitle = item.source?.book_short || item.source?.book || 'Материал';
    const isCr = item.source?.book_id === 'cr-rf' || Boolean(item.minzdrav_url);
    const pageLabel = isCr
      ? (item.source?.year ? `${item.source.year} г.` : 'КР Минздрава')
      : (page ? `стр. ${page}` : (item.pages ? `${item.pages} стр.` : `стр. ${item.source?.pages || 1}`));
    const hasIcd = Array.isArray(item.icd10) && item.icd10.length > 0;
    const formatBadge = item.isCustom ? `<span class="tag-pill" style="color: var(--accent);">${getFormatBadgeLabel(item.format || 'pdf')}</span>` : '';
    const crLinks = isCr ? `
      <div class="card-cr-actions">
        ${item.minzdrav_url ? `<a href="${sanitizeHref(item.minzdrav_url)}" target="_blank" rel="noopener noreferrer" class="card-cr-btn" data-external-link="true" title="Открыть рекомендацию на сайте Минздрава РФ">Минздрав РФ ↗</a>` : ''}
        ${item.pdf_url ? `<a href="${sanitizeHref(item.pdf_url)}" target="_blank" rel="noopener noreferrer" class="card-cr-btn card-cr-btn--pdf" data-external-link="true" title="Скачать официальный PDF-документ Минздрава">PDF Минздрава ⬇</a>` : ''}
      </div>
    ` : '';

    return `
      <article class="card-tile" data-id="${item.id}" data-page="${page || ''}" style="animation-delay: ${Math.min(index * 25, 200)}ms">
        <div>
          <div class="card-meta-bar">
            <span class="card-source-tag">${bookTitle}</span>
            <span class="card-page-meta">${pageLabel}</span>
          </div>
          
          <h2 class="card-title">${item.title}</h2>

          ${snippet ? `<p class="card-snippet">${escapeHtml(snippet)}</p>` : ''}

          ${item.quick_facts ? `
            <ul class="card-summary-list">
              ${item.quick_facts.slice(0, 2).map(f => `<li>${f}</li>`).join('')}
            </ul>
          ` : ''}

          ${crLinks}
        </div>

        <div class="card-footer-tags">
          ${formatBadge}
          ${hasIcd ? item.icd10.slice(0, 3).map(c => `<span class="tag-pill">${c}</span>`).join('') : ''}
        </div>
      </article>
    `;
  }).join('');

  bindBack();
  bindCrOnlineHandlers();

  // Изолируем клики по внешним ссылкам Минздрава от открытия модального окна ридера
  articlesList.querySelectorAll('[data-external-link="true"]').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  });

  // Click card to open modal (and jump to the found page) or open calculator
  articlesList.querySelectorAll('.card-tile[data-id]').forEach(card => {
    card.addEventListener('click', () => {
      const id = card.getAttribute('data-id');
      const page = parseInt(card.getAttribute('data-page'), 10) || null;
      const article = catalogData.find(a => a.id === id);
      if (article) openArticleModal(article, page);
    });
  });
  articlesList.querySelectorAll('[data-search-calc]').forEach(card => {
    card.addEventListener('click', () => {
      const calcId = card.getAttribute('data-search-calc');
      navigateToTab('calc');
      selectCalc(calcId);
      renderCalcGroups();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

function toggleBookmarkById(articleId) {
  if (bookmarks.includes(articleId)) {
    bookmarks = bookmarks.filter(b => b !== articleId);
  } else {
    bookmarks.push(articleId);
  }
  localStorage.setItem('gem_bookmarks', JSON.stringify(bookmarks));
  if (currentTab === 'bookmarks') renderBookmarks();
}

reader = createReader({
  parseMarkdown,
  getCatalog: () => catalogData,
  isBookmarked: (id) => bookmarks.includes(id),
  onToggleBookmark: toggleBookmarkById,
  onNotesChanged: () => {
    if (currentTab === 'bookmarks') renderBookmarks();
  },
  onClose: () => {
    if (navLevel === 'my-materials') {
      renderMyMaterialsTiles();
    } else if (navLevel === 'books') {
      renderBookTiles();
    } else if (currentTab === 'search') {
      performSearch();
    }
  },
});

// Fullscreen Reader View Logic
function openArticleModal(article, targetPage = null) {
  if (reader) reader.open(article, targetPage);
}

// Search input handling
searchInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.isComposing && activeBookFilter === 'cr-rf' && searchInput.value.trim()) {
    e.preventDefault();
    searchInput.blur();
    if (!crSearchOnlineActive || !crSearchOnlineLoading) loadOnlineCrForSearch(searchInput.value);
  }
});

searchInput.addEventListener('input', (e) => {
  const query = e.target.value;
  if (!query.trim()) {
    calcReturnContext = null;
    crSearchOnlineActive = false;
  } else if (crSearchOnlineActive && query.trim() !== crSearchOnlineQuery) {
    crSearchOnlineActive = false;
  }
  clearSearchBtn.style.display = query ? 'flex' : 'none';
  performSearch();
});

clearSearchBtn.addEventListener('click', () => {
  calcReturnContext = null;
  crSearchOnlineActive = false;
  searchInput.value = '';
  clearSearchBtn.style.display = 'none';
  performSearch();
  searchInput.focus();
});

// Калькуляторы: плитки групп по аналогии с навигацией по источникам
const CALC_ICON_BODY = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M4 9h16v6H4zM8 9v3m4-3v4m4-4v3"/></svg>`;
const CALC_ICON_LAB = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 3h6M10 3v6l-5 9a2 2 0 001.7 3h10.6a2 2 0 001.7-3l-5-9V3M7.5 15h9"/></svg>`;
const CALC_ICON_RISK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3l7 3v6c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6l7-3zM9 12l2 2 4-4"/></svg>`;

const CALC_GROUPS = [
  { id: 'body', kind: 'Рост, вес и площадь тела', title: 'Антропометрия', names: 'BSA, ИМТ', icon: CALC_ICON_BODY },
  { id: 'gfr', kind: 'Функция почек', title: 'СКФ', names: 'CKD-EPI, MDRD, клиренс Cockcroft-Gault', icon: CALC_ICON_LAB },
  { id: 'risk', kind: 'Функциональный статус и оценка риска', title: 'Шкалы', names: 'Карновский, ECOG, 4T, Хорана, Женева, IMPEDE VTE', icon: CALC_ICON_RISK },
];

let activeCalcGroup = 'all';
let activeCalcId = null;
let calcQuery = '';
const calcGroupsEl = document.getElementById('calcGroups');
const calcGridEl = document.getElementById('calcGrid');
const calcSearchContainer = document.getElementById('calcSearchContainer');
const calcSearchInput = document.getElementById('calcSearchInput');
const clearCalcSearchBtn = document.getElementById('clearCalcSearchBtn');
const calcCards = () => [...document.querySelectorAll('#calcView .panel-card[data-calc-group]')];

function estimateAdultGfr(formula, creatinineMgDl, age, sex) {
  if (!Number.isInteger(age) || age < 18 || !Number.isFinite(creatinineMgDl) ||
      creatinineMgDl <= 0 || !['male', 'female'].includes(sex)) return null;
  const female = sex === 'female';
  if (formula === 'mdrd') {
    return 175 * creatinineMgDl ** -1.154 * age ** -0.203 * (female ? 0.742 : 1);
  }
  const ratio = creatinineMgDl / (female ? 0.7 : 0.9);
  return 142 * Math.min(ratio, 1) ** (female ? -0.241 : -0.302) *
    Math.max(ratio, 1) ** -1.2 * 0.9938 ** age * (female ? 1.012 : 1);
}

const GFR_CATEGORIES = [
  { min: 90, tone: 'green', label: 'G1 · Нормальная или высокая СКФ' },
  { min: 60, tone: 'amber', label: 'G2 · Незначительное снижение' },
  { min: 45, tone: 'amber', label: 'G3a · Лёгкое или умеренное снижение' },
  { min: 30, tone: 'orange', label: 'G3b · Умеренное или выраженное снижение' },
  { min: 15, tone: 'red', label: 'G4 · Выраженное снижение' },
  { min: 0, tone: 'red', label: 'G5 · Очень низкая СКФ' },
];

function getGfrCategory(estimate) {
  return Number.isFinite(estimate)
    ? GFR_CATEGORIES.find(({ min }) => estimate >= min)
    : undefined;
}

for (const card of document.querySelectorAll('[data-gfr-formula]')) {
  const sex = card.querySelector('[data-gfr-sex]');
  const age = card.querySelector('[data-gfr-age]');
  const creatinine = card.querySelector('[data-gfr-creatinine]');
  const unit = card.querySelector('[data-gfr-unit]');
  const result = card.querySelector('[data-gfr-result]');
  const category = card.querySelector('[data-gfr-category]');
  const resultPanel = category.closest('.metric-display-row');
  card.addEventListener('input', () => {
    const creatinineMgDl = creatinine.valueAsNumber / (unit.value === 'umol' ? 88.4 : 1);
    const estimate = estimateAdultGfr(card.dataset.gfrFormula, creatinineMgDl, age.valueAsNumber, sex.value);
    result.textContent = Number.isFinite(estimate) ? estimate.toLocaleString('ru', {
      minimumFractionDigits: 1, maximumFractionDigits: 1,
    }) : '—';
    const stratum = getGfrCategory(estimate);
    category.hidden = !stratum;
    category.textContent = stratum ? `KDIGO: ${stratum.label}` : '';
    if (stratum) resultPanel.dataset.gfrTone = stratum.tone;
    else delete resultPanel.dataset.gfrTone;
  });
}

for (const card of document.querySelectorAll('[data-performance-scale]')) {
  const grade = card.querySelector('[data-performance-grade]');
  const result = card.querySelector('[data-performance-result]');
  const description = card.querySelector('[data-performance-description]');
  grade.addEventListener('change', () => {
    result.textContent = grade.value || '—';
    description.hidden = !grade.value;
    description.textContent = grade.value ? grade.selectedOptions[0].textContent.split(' · ')[1] : '';
  });
}

function calcMeta(card, index) {
  const groupId = card.getAttribute('data-calc-group');
  const group = CALC_GROUPS.find(g => g.id === groupId);
  return {
    id: `calc-${index}`,
    groupId,
    group,
    label: card.querySelector('.panel-label')?.textContent.trim() || '',
    title: card.querySelector('.panel-title')?.textContent.trim() || 'Калькулятор',
  };
}

function calcTile(meta, index, showGroup = false) {
  return `
    <button class="source-tile calc-tile" data-calc-target="${meta.id}" style="animation-delay: ${Math.min(index * 35, 200)}ms">
      <span class="source-tile-icon">${meta.group?.icon || ''}</span>
      <span class="source-tile-body">
        <span class="source-tile-kind">${showGroup ? (meta.group?.title || '') : (meta.group?.kind || '')}</span>
        <span class="source-tile-title">${meta.title}</span>
        <span class="source-tile-count">${meta.label}</span>
      </span>
      <span class="source-tile-arrow" aria-hidden="true">→</span>
    </button>`;
}

function bindCalcBack(handler, label = '← Назад') {
  calcGroupsEl.innerHTML = '';
  setHeaderBack(() => {
    handler();
    renderCalcGroups();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, label);
}

function resetCalcQuery() {
  calcQuery = '';
  activeCalcGroup = 'all';
  activeCalcId = null;
  if (calcSearchInput) calcSearchInput.value = '';
  if (clearCalcSearchBtn) clearCalcSearchBtn.style.display = 'none';
}

function selectCalc(id) {
  calcQuery = '';
  activeCalcGroup = 'all';
  activeCalcId = id;
  if (calcSearchInput) calcSearchInput.value = '';
  if (clearCalcSearchBtn) clearCalcSearchBtn.style.display = 'none';
}

function getCalcSourceQuery(card) {
  if (card.querySelector('#bsaHeight')) return 'доза';
  if (card.querySelector('#ancWBC')) {
    const val = parseFloat(document.getElementById('ancResult')?.dataset.numValue);
    return (!Number.isNaN(val) && val < 0.5) ? 'фебрильная нейтропения' : 'нейтропения';
  }
  if (card.querySelector('#crclAge')) {
    const val = parseFloat(document.getElementById('crclResult')?.dataset.numValue);
    return (!Number.isNaN(val) && val < 60) ? 'леналидомид' : 'креатинин';
  }
  if (card.querySelector('#fourT1')) {
    const val = parseFloat(document.getElementById('fourTScore')?.dataset.numValue);
    return (!Number.isNaN(val) && val >= 4) ? 'гепарин' : 'тромбоцитопения';
  }
  if (card.querySelector('#bmiHeight')) return 'индекс массы тела';
  if (card.querySelector('#khoranaCancer')) return 'тромбоз';
  if (card.querySelector('#genevaHR')) return 'ТЭЛА';
  if (card.querySelector('#impedeImid')) return 'множественная миелома';
  return card.querySelector('.panel-title')?.textContent.trim() || '';
}

function navigateToSourcesSearch(query, calcId) {
  const searchDock = document.querySelector('.dock-btn[data-tab="search"]');
  if (searchDock) searchDock.click();
  calcReturnContext = calcId ? { calcId } : null;
  activeBookFilter = 'all';
  navLevel = 'sources';
  updateBookChipStates();
  searchInput.value = query;
  clearSearchBtn.style.display = query ? 'flex' : 'none';
  performSearch();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function ensureCalcSourceButtons() {
  calcCards().forEach((card) => {
    if (card.querySelector('.calc-source-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'calc-source-btn';
    btn.innerHTML = `
      <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z" clip-rule="evenodd"/></svg>
      <span>Найти в источниках</span>
      <span aria-hidden="true">→</span>
    `;
    btn.addEventListener('click', () => {
      navigateToSourcesSearch(getCalcSourceQuery(card), card.dataset.calcId || activeCalcId);
    });
    card.appendChild(btn);
  });
}

function renderCalcGroups() {
  const cards = calcCards();
  if (!calcGroupsEl) return;
  ensureCalcSourceButtons();

  cards.forEach((card, index) => {
    if (!card.dataset.calcId) card.dataset.calcId = `calc-${index}`;
  });
  const metas = cards.map((card, index) => calcMeta(card, index));
  if (calcSearchContainer) {
    calcSearchContainer.style.display = activeCalcId === null ? 'flex' : 'none';
  }
  if (clearCalcSearchBtn) clearCalcSearchBtn.style.display = calcQuery ? 'flex' : 'none';
  calcGridEl?.classList.toggle('calc-single', activeCalcId !== null);

  // Поиск по калькуляторам — плоский список совпадений из всех групп.
  if (calcQuery) {
    const found = metas.filter(m =>
      `${m.title} ${m.label} ${m.group?.title || ''} ${m.group?.kind || ''}`
        .toLowerCase().includes(calcQuery)
    );
    navTitle.textContent = 'Результаты поиска';
    itemCount.textContent = `${found.length} ${pluralForm(found.length, ['инструмент', 'инструмента', 'инструментов'])}`;
    if (!found.length) {
      bindCalcBack(resetCalcQuery, '← В калькуляторы');
      calcGroupsEl.insertAdjacentHTML('beforeend', `<div class="calc-empty">Ничего не найдено. Попробуйте «BSA», «тромбоз» или «Cockcroft».</div>`);
      return;
    }
    bindCalcBack(resetCalcQuery, '← В калькуляторы');
    calcGroupsEl.insertAdjacentHTML('beforeend', found.map((m, i) => calcTile(m, i, true)).join(''));
    calcGroupsEl.querySelectorAll('[data-calc-target]').forEach(tile => {
      tile.addEventListener('click', () => {
        selectCalc(tile.getAttribute('data-calc-target'));
        renderCalcGroups();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
  } else if (activeCalcId !== null) {
    const meta = metas.find(m => m.id === activeCalcId) || metas[0];
    navTitle.textContent = 'Калькуляторы';
    if (itemCount) itemCount.style.display = 'none';
    const parentTitle = meta.group?.title || 'Калькуляторы';
    bindCalcBack(() => {
      activeCalcId = null;
      activeCalcGroup = meta.group ? meta.groupId : 'all';
    }, `← В ${parentTitle}`);
  } else if (activeCalcGroup === 'all') {
    setHeaderBack(null);
    navTitle.textContent = 'Калькуляторы';
    if (itemCount) {
      itemCount.style.display = 'block';
      itemCount.textContent = `${CALC_GROUPS.length} ${pluralForm(CALC_GROUPS.length, ['группа', 'группы', 'групп'])}`;
    }
    calcGroupsEl.innerHTML = CALC_GROUPS.map((group, index) => {
      const count = metas.filter(m => m.groupId === group.id).length;
      return `
        <button class="source-tile" data-calc-group-target="${group.id}" style="animation-delay: ${Math.min(index * 40, 200)}ms">
          <span class="source-tile-icon">${group.icon}</span>
          <span class="source-tile-body">
            <span class="source-tile-kind">${group.kind}</span>
            <span class="source-tile-title">${group.title}</span>
            <span class="source-tile-count">${count} ${pluralForm(count, ['инструмент', 'инструмента', 'инструментов'])} · ${group.names}</span>
          </span>
          <span class="source-tile-arrow" aria-hidden="true">→</span>
        </button>`;
    }).join('');
    calcGroupsEl.querySelectorAll('[data-calc-group-target]').forEach(tile => {
      tile.addEventListener('click', () => {
        activeCalcGroup = tile.getAttribute('data-calc-group-target');
        renderCalcGroups();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
  } else {
    const group = CALC_GROUPS.find(g => g.id === activeCalcGroup);
    const items = metas.filter(m => m.groupId === activeCalcGroup);
    navTitle.textContent = group?.title || 'Калькуляторы';
    if (itemCount) {
      itemCount.style.display = 'block';
      itemCount.textContent = `${items.length} ${pluralForm(items.length, ['инструмент', 'инструмента', 'инструментов'])}`;
    }
    bindCalcBack(() => { activeCalcGroup = 'all'; }, '← В калькуляторы');
    calcGroupsEl.insertAdjacentHTML('beforeend', items.map((m, i) => calcTile(m, i)).join(''));
    calcGroupsEl.querySelectorAll('[data-calc-target]').forEach(tile => {
      tile.addEventListener('click', () => {
        selectCalc(tile.getAttribute('data-calc-target'));
        renderCalcGroups();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
  }

  if (calcGridEl) {
    calcGridEl.classList.toggle('calc-single', activeCalcId !== null);
  }
  cards.forEach(card => {
    if (!card.dataset.calcColsWrapped) {
      card.dataset.calcColsWrapped = '1';
      const children = Array.from(card.children);
      const leftNodes = [];
      const rightNodes = [];
      children.forEach(ch => {
        if (ch.classList.contains('panel-header')) return;
        if (ch.classList.contains('metric-display-row') || ch.classList.contains('calc-source-btn')) {
          rightNodes.push(ch);
        } else {
          leftNodes.push(ch);
        }
      });
      if (leftNodes.length && rightNodes.length) {
        const leftCol = document.createElement('div');
        leftCol.className = 'calc-left-col';
        leftNodes.forEach(n => leftCol.appendChild(n));
        const rightCol = document.createElement('div');
        rightCol.className = 'calc-right-col';
        rightNodes.forEach(n => rightCol.appendChild(n));
        card.appendChild(leftCol);
        card.appendChild(rightCol);
      }
    }
    card.style.display = card.dataset.calcId === activeCalcId ? '' : 'none';
  });
}

if (calcSearchInput) {
  calcSearchInput.addEventListener('input', (e) => {
    calcQuery = e.target.value.trim().toLowerCase();
    activeCalcGroup = 'all';
    activeCalcId = null;
    if (clearCalcSearchBtn) clearCalcSearchBtn.style.display = calcQuery ? 'flex' : 'none';
    renderCalcGroups();
  });
}
if (clearCalcSearchBtn) {
  clearCalcSearchBtn.addEventListener('click', () => {
    calcQuery = '';
    activeCalcGroup = 'all';
    activeCalcId = null;
    if (calcSearchInput) calcSearchInput.value = '';
    clearCalcSearchBtn.style.display = 'none';
    renderCalcGroups();
    calcSearchInput?.focus();
  });
}

// ==========================================================================
// Главный экран (Home View), 3 настраиваемых виджета и переключение разделов
// ==========================================================================
const DEFAULT_HOME_WIDGETS = [
  { kind: 'calc', id: 'calc-0', label: 'BSA (доза)', sub: 'Калькулятор' },
  { kind: 'book', id: 'algorithms', label: 'Алгоритмы', sub: 'Учебник' },
  { kind: 'article', id: 'emergency-tls', label: 'СЛО', sub: 'Протокол' },
];
let homeWidgetsEditing = false;
let editingWidgetSlot = 0;

function getHomeWidgets() {
  try {
    const raw = JSON.parse(localStorage.getItem('gem_home_widgets') || 'null');
    if (Array.isArray(raw) && raw.length === 3) return raw;
  } catch (_) { /* ignore */ }
  return [...DEFAULT_HOME_WIDGETS];
}

function saveHomeWidgets(list) {
  localStorage.setItem('gem_home_widgets', JSON.stringify(list));
}

const CALC_PREVIEWS = {
  bsa: 'Формула Mosteller · Рост, вес и расчёт доз химиотерапии',
  anc: 'Абсолютное число нейтрофилов · Оценка степени нейтропении (CTCAE)',
  crcl: 'Формула Cockcroft-Gault · Клиренс креатинина и коррекция доз',
  '4t': 'Шкала 4T · Диагностика гепарин-индуцированной тромбоцитопении',
  khorana: 'Шкала Хорана · Оценка риска ВТЭО при химиотерапии (ASCO / RUSSCO)',
  geneva: 'Пересмотренная Женевская шкала вероятности ТЭЛА',
  impede: 'Шкала IMPEDE VTE · Риск тромбозов при множественной миеломе',
};

function getWidgetPreviewData(w) {
  if (!w) return { subtitle: 'Нажмите, чтобы выбрать быстрый доступ', cover: '' };
  if (w.kind === 'calc') {
    return { subtitle: CALC_PREVIEWS[w.id] || 'Быстрый клинический расчёт', cover: '' };
  }
  if (w.kind === 'book') {
    const items = catalogData.filter((a) => a.source?.book_id === w.id);
    const first = items[0];
    const pages = items.reduce((s, a) => s + (Number(a.pdf?.pages) || Number(a.pages) || 0), 0);
    const subtitle = first
      ? `${first.source?.book || w.label}${items.length ? ` · ${items.length} ${pluralForm(items.length, ['глава', 'главы', 'глав'])}` : ''}${pages ? ` · ${pages} стр.` : ''}`
      : 'Открыть учебник';
    return { subtitle, cover: first?.source?.book_cover || '' };
  }
  if (w.kind === 'article') {
    const art = catalogData.find((a) => a.id === w.id);
    const subtitle = art
      ? (art.snippet || art.quick_facts?.[0] || art.title || 'Открыть материал')
      : 'Открыть протокол или статью';
    return { subtitle, cover: '' };
  }
  return { subtitle: '', cover: '' };
}

function renderHomeWidgets() {
  if (!homeWidgetsRow) return;
  const list = getHomeWidgets();
  homeWidgetsRow.innerHTML = list.map((w, idx) => {
    const kind = w?.sub || 'Быстро';
    const title = w?.label || '+ Добавить';
    const prev = getWidgetPreviewData(w);
    const pending = !catalogData.length && (w?.kind === 'article' || w?.kind === 'book');
    return `
      <button type="button" class="home-widget-btn ${homeWidgetsEditing ? 'is-editing' : ''}" data-widget-slot="${idx}" ${pending && !homeWidgetsEditing ? 'disabled' : ''}>
        <span class="home-widget-content">
          <span class="home-widget-kind">${escapeHtml(kind)}</span>
          <span class="home-widget-title">${escapeHtml(title)}</span>
          ${prev.subtitle ? `<span class="home-widget-preview">${escapeHtml(prev.subtitle)}</span>` : ''}
        </span>
        ${prev.cover ? `<img class="home-widget-thumb" src="${escapeHtml(prev.cover)}" alt="" loading="lazy">` : '<span class="home-widget-arrow" aria-hidden="true">→</span>'}
        ${homeWidgetsEditing ? '<span class="home-widget-edit-badge" aria-hidden="true">✎</span>' : ''}
      </button>
    `;
  }).join('');

  homeWidgetsRow.querySelectorAll('[data-widget-slot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const slot = Number(btn.getAttribute('data-widget-slot'));
      if (homeWidgetsEditing) {
        openHomeWidgetPicker(slot);
        return;
      }
      const w = getHomeWidgets()[slot];
      if (!w) {
        openHomeWidgetPicker(slot);
        return;
      }
      if (w.kind === 'calc') {
        navigateToTab('calc');
        activeCalcId = w.id;
        renderCalcGroups();
      } else if (w.kind === 'book') {
        navigateToTab('search');
        setActiveBookFilter(w.id);
      } else if (w.kind === 'article') {
        const art = catalogData.find((a) => a.id === w.id);
        navigateToTab('search');
        if (art) openArticleModal(art);
      }
    });
  });
}

function openHomeWidgetPicker(slot) {
  if (!homeWidgetSheet || !homeWidgetPickerList) return;
  editingWidgetSlot = slot;
  if (homeWidgetSearch) homeWidgetSearch.value = '';
  renderWidgetPickerOptions('');
  homeWidgetSheet.classList.add('open');
}

function renderWidgetPickerOptions(filterText) {
  if (!homeWidgetPickerList) return;
  const q = filterText.trim().toLowerCase();
  const options = [];

  // 1. Калькуляторы
  calcCards().forEach((card, idx) => {
    const title = card.querySelector('.panel-title')?.textContent.trim() || `Калькулятор ${idx + 1}`;
    const short = title.split('(')[0].trim();
    options.push({ kind: 'calc', id: `calc-${idx}`, label: short, sub: 'Калькулятор', full: title });
  });

  // 2. Учебники
  const seenBooks = new Set();
  catalogData.forEach((a) => {
    const bid = a.source?.book_id;
    if (bid && bid !== 'emergency' && !seenBooks.has(bid)) {
      seenBooks.add(bid);
      const short = a.source?.book_short || a.source?.book || bid;
      options.push({ kind: 'book', id: bid, label: short, sub: 'Учебник', full: short });
    }
  });

  // 3. Статьи / протоколы
  catalogData.forEach((a) => {
    const sub = a.source?.book_short || 'Статья';
    options.push({ kind: 'article', id: a.id, label: a.title, sub, full: `${a.title} ${sub}` });
  });

  const filtered = q
    ? options.filter((o) => o.full.toLowerCase().includes(q) || o.sub.toLowerCase().includes(q))
    : options.slice(0, 30);

  homeWidgetPickerList.innerHTML = filtered.map((o, i) => `
    <button type="button" class="reader-toc-item" data-pick-idx="${i}">
      <span>${escapeHtml(o.label)}</span>
      <small>${escapeHtml(o.sub)}</small>
    </button>
  `).join('');

  homeWidgetPickerList.querySelectorAll('[data-pick-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const chosen = filtered[Number(btn.getAttribute('data-pick-idx'))];
      if (!chosen) return;
      const list = getHomeWidgets();
      list[editingWidgetSlot] = { kind: chosen.kind, id: chosen.id, label: chosen.label, sub: chosen.sub };
      saveHomeWidgets(list);
      homeWidgetsEditing = false;
      homeEditWidgetsBtn?.classList.remove('active');
      if (homeEditWidgetsBtn) homeEditWidgetsBtn.textContent = 'Настроить';
      homeWidgetSheet.classList.remove('open');
      renderHomeWidgets();
    });
  });
}

function initHomeScreen() {
  if (homeDateEl) {
    const formatted = new Intl.DateTimeFormat('ru-RU', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(new Date());
    homeDateEl.textContent = formatted.charAt(0).toUpperCase() + formatted.slice(1);
  }

  document.querySelectorAll('[data-home-nav]').forEach((tile) => {
    tile.addEventListener('click', () => {
      const nav = tile.getAttribute('data-home-nav');
      if (nav === 'books') {
        navigateToTab('search', { navLevel: 'books', bookFilter: 'all' });
      } else if (nav === 'cr-rf') {
        navigateToTab('search', { navLevel: 'articles', bookFilter: 'cr-rf' });
      } else if (nav === 'emergency') {
        navigateToTab('search', { navLevel: 'articles', bookFilter: 'emergency' });
      } else if (nav === 'my-materials') {
        navigateToTab('search', { navLevel: 'my-materials', bookFilter: 'my-materials' });
      } else if (nav === 'sources' || nav === 'search') {
        navigateToTab('search', { navLevel: 'sources', bookFilter: 'all' });
      } else {
        navigateToTab(nav);
      }
    });
  });

  brandHomeBtn?.addEventListener('click', () => navigateToTab('home'));
  brandHomeBtn?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      navigateToTab('home');
    }
  });

  homeEditWidgetsBtn?.addEventListener('click', () => {
    homeWidgetsEditing = !homeWidgetsEditing;
    homeEditWidgetsBtn.classList.toggle('active', homeWidgetsEditing);
    homeEditWidgetsBtn.textContent = homeWidgetsEditing ? 'Готово' : 'Настроить';
    renderHomeWidgets();
  });

  homeSearchBtn?.addEventListener('click', () => {
    navigateToTab('search', { navLevel: 'sources', bookFilter: 'all' });
    requestAnimationFrame(() => searchInput?.focus());
  });

  homeWidgetSheetClose?.addEventListener('click', () => homeWidgetSheet?.classList.remove('open'));
  homeWidgetSearch?.addEventListener('input', (e) => renderWidgetPickerOptions(e.target.value));
}

function animateLogoMorph(fromEl, toEl) {
  if (!fromEl || !toEl) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const fromRect = fromEl.getBoundingClientRect();
  if (!fromRect.width || !fromRect.height) return;

  requestAnimationFrame(() => {
    const toRect = toEl.getBoundingClientRect();
    if (!toRect.width || !toRect.height) return;
    const dx = (fromRect.left + fromRect.width / 2) - (toRect.left + toRect.width / 2);
    const dy = (fromRect.top + fromRect.height / 2) - (toRect.top + toRect.height / 2);
    const scale = fromRect.width / toRect.width;

    toEl.animate(
      [
        { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale})` },
        { transform: 'translate3d(0, 0, 0) scale(1)' }
      ],
      { duration: 290, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    );
  });
}

function navigateToTab(tab, options = {}) {
  const prevTab = currentTab;
  const wasHome = prevTab === 'home' && homeView && homeView.style.display !== 'none';
  currentTab = tab;
  const isHome = tab === 'home';

  const homeLogoEl = homeView?.querySelector('.home-logo');
  const brandLogoEl = brandHomeBtn?.querySelector('.brand-logo');
  const fromRectEl = wasHome && !isHome ? homeLogoEl : (!wasHome && isHome ? brandLogoEl : null);
  const fromRect = fromRectEl ? fromRectEl.getBoundingClientRect() : null;

  if (homeView) homeView.style.display = isHome ? 'flex' : 'none';
  if (appHeader) appHeader.style.display = isHome ? 'none' : 'block';
  if (dockBar) dockBar.style.display = isHome ? 'none' : 'block';
  document.body.classList.toggle('on-home', isHome);

  if (fromRect && fromRect.width > 0) {
    const targetLogo = isHome ? homeLogoEl : brandLogoEl;
    if (targetLogo) {
      animateLogoMorph({ getBoundingClientRect: () => fromRect }, targetLogo);
    }
  }

  if (isHome) {
    searchView.style.display = 'none';
    calcView.style.display = 'none';
    bookmarksView.style.display = 'none';
    renderHomeWidgets();
    window.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }

  homeView?.classList.remove('home-animate');

  dockButtons.forEach((b) => {
    const active = b.getAttribute('data-tab') === tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  if (tab === 'search') {
    searchView.style.display = 'block';
    calcView.style.display = 'none';
    bookmarksView.style.display = 'none';
    searchContainer.style.display = 'flex';
    itemCount.style.display = 'block';

    if (options.navLevel) {
      navLevel = options.navLevel;
      activeBookFilter = options.bookFilter || 'all';
    } else if (options.reset !== false) {
      navLevel = 'sources';
      activeBookFilter = 'all';
    }

    searchInput.value = '';
    clearSearchBtn.style.display = 'none';
    crSearchOnlineActive = false;
    updateBookChipStates();
    performSearch();
  } else if (tab === 'calc') {
    searchView.style.display = 'none';
    calcView.style.display = 'block';
    bookmarksView.style.display = 'none';
    searchContainer.style.display = 'none';
    if (bookFilterScroll) bookFilterScroll.style.display = 'none';
    navTitle.textContent = 'Калькуляторы';
    resetCalcQuery();
    renderCalcGroups();
    itemCount.style.display = 'block';
  } else if (tab === 'bookmarks') {
    setHeaderBack(null);
    searchView.style.display = 'none';
    calcView.style.display = 'none';
    bookmarksView.style.display = 'block';
    searchContainer.style.display = 'none';
    if (bookFilterScroll) bookFilterScroll.style.display = 'none';
    navTitle.textContent = 'Избранное';
    itemCount.textContent = `${bookmarks.length} ${bookmarks.length === 1 ? 'статья' : 'статей'}`;
    itemCount.style.display = 'block';
    renderBookmarks();
  }
}

// Bottom Dock Navigation
dockButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    const tab = btn.getAttribute('data-tab');
    if (tab === 'search') {
      navigateToTab('search', { navLevel: 'sources', bookFilter: 'all' });
    } else {
      navigateToTab(tab);
    }
  });
});

const bookmarksSubtabs = document.getElementById('bookmarksSubtabs');

if (bookmarksSubtabs) {
  bookmarksSubtabs.querySelectorAll('[data-bm-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeBookmarkSubtab = btn.getAttribute('data-bm-tab');
      bookmarksSubtabs.querySelectorAll('[data-bm-tab]').forEach(b => {
        const isActive = b === btn;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });
      renderBookmarks();
    });
  });
}

async function renderBookmarks() {

  if (activeBookmarkSubtab === 'notes') {
    const notes = await getAllNotes();
    itemCount.textContent = `${notes.length} ${pluralForm(notes.length, ['заметка', 'заметки', 'заметок'])}`;
    if (notes.length === 0) {
      bookmarksList.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 60px 20px;">Заметок пока нет. Откройте любую страницу или протокол и нажмите «Заметка».</div>`;
      return;
    }

    const COLOR_MAP = {
      blue: { label: 'Важно', hex: '#0071e3' },
      amber: { label: 'Схема', hex: '#d97706' },
      rose: { label: 'Дозировка', hex: '#e11d48' },
      emerald: { label: 'Заметка', hex: '#059669' },
    };

    const exportBar = `
      <div style="grid-column: 1 / -1; display: flex; justify-content: flex-end; margin-bottom: 4px;">
        <button type="button" class="btn-secondary" id="exportNotesBtn" style="font-size: 0.82rem; min-height: 36px; padding: 0 14px;">Экспорт заметок (JSON)</button>
      </div>
    `;

    bookmarksList.innerHTML = exportBar + notes.map(n => {
      const col = COLOR_MAP[n.color] || COLOR_MAP.blue;
      const dateStr = new Date(n.updatedAt || n.createdAt).toLocaleDateString('ru-RU');
      return `
        <article class="card-tile note-bookmark-card" data-note-id="${n.id}" data-article-id="${n.articleId}" data-page="${n.page || ''}">
          <div>
            <div class="card-meta-bar">
              <span class="card-source-tag">${escapeHtml(n.bookShort || 'Источник')}${n.page ? ` · стр. ${n.page}` : ''}</span>
              <span class="note-badge-pill" style="--note-color: ${col.hex}">${col.label}</span>
            </div>
            <h2 class="card-title" style="font-size: 0.92rem; margin-bottom: 6px;">${escapeHtml(n.title)}</h2>
            <p class="note-bookmark-body">${escapeHtml(n.text)}</p>
          </div>
          <div class="card-footer-tags" style="justify-content: space-between; align-items: center;">
            <span class="tag-pill">${dateStr}</span>
            <button type="button" class="btn-minimal note-del-btn" data-delete-bm-note="${n.id}">Удалить</button>
          </div>
        </article>
      `;
    }).join('');

    document.getElementById('exportNotesBtn')?.addEventListener('click', async () => {
      const jsonStr = await exportNotesJSON();
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gem-notes-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Заметки экспортированы в JSON');
    });

    bookmarksList.querySelectorAll('.note-bookmark-card').forEach(card => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-delete-bm-note]')) return;
        const artId = card.getAttribute('data-article-id');
        const page = parseInt(card.getAttribute('data-page'), 10) || null;
        const article = catalogData.find(a => a.id === artId);
        if (article) openArticleModal(article, page);
      });
    });

    bookmarksList.querySelectorAll('[data-delete-bm-note]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!window.confirm('Удалить эту заметку?')) return;
        await deleteNote(btn.getAttribute('data-delete-bm-note'));
        renderBookmarks();
      });
    });
    return;
  }

  const items = catalogData.filter(item => bookmarks.includes(item.id));
  itemCount.textContent = `${items.length} ${pluralForm(items.length, ['статья', 'статьи', 'статей'])}`;
  if (items.length === 0) {
    bookmarksList.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 60px 20px;">В избранном пока нет сохраненных статей.</div>`;
    return;
  }
  bookmarksList.innerHTML = items.map(item => `
    <article class="card-tile" data-id="${item.id}">
      <div class="card-meta-bar">
        <span class="card-source-tag">${item.source.book_short || item.source.book}</span>
        <span class="tag-pill">стр. ${item.source.pages}</span>
      </div>
      <h2 class="card-title">${item.title}</h2>
    </article>
  `).join('');

  bookmarksList.querySelectorAll('.card-tile').forEach(card => {
    card.addEventListener('click', () => {
      const id = card.getAttribute('data-id');
      const article = catalogData.find(a => a.id === id);
      if (article) openArticleModal(article);
    });
  });
}

// Плавная анимация финального значения калькуляторов (быстрый набор цифр)
const REDUCED_MOTION = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function animateMetricValue(elId, target, decimals = 0, unit = '') {
  const el = document.getElementById(elId);
  if (!el) return;
  const endVal = Number(target) || 0;
  const startVal = el.dataset.numValue !== undefined ? parseFloat(el.dataset.numValue) : 0;
  el.dataset.numValue = String(endVal);
  const unitHtml = unit ? ` <span class="metric-unit">${unit}</span>` : '';

  if (el._animFrame) cancelAnimationFrame(el._animFrame);

  if (REDUCED_MOTION || Math.abs(endVal - startVal) < 0.0001) {
    el.innerHTML = `${endVal.toFixed(decimals)}${unitHtml}`;
    return;
  }

  const duration = 280;
  const t0 = performance.now();
  el.classList.remove('metric-pop');

  const step = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    const eased = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
    const current = startVal + (endVal - startVal) * eased;
    el.innerHTML = `${current.toFixed(decimals)}${unitHtml}`;
    if (p < 1) {
      el._animFrame = requestAnimationFrame(step);
    } else {
      el.innerHTML = `${endVal.toFixed(decimals)}${unitHtml}`;
      el._animFrame = null;
      el.classList.add('metric-pop');
      setTimeout(() => el.classList.remove('metric-pop'), 220);
    }
  };
  el._animFrame = requestAnimationFrame(step);
}

// Calculators
window.calculateBSA = function() {
  const h = parseFloat(document.getElementById('bsaHeight').value);
  const w = parseFloat(document.getElementById('bsaWeight').value);
  const dose = parseFloat(document.getElementById('bsaDose').value) || 0;
  
  if (h > 0 && w > 0) {
    const bsa = Math.sqrt((h * w) / 3600);
    animateMetricValue('bsaResult', bsa, 2, 'м²');
    
    if (dose > 0) {
      animateMetricValue('bsaTotalDose', Math.round(bsa * dose), 0, 'мг');
    } else {
      const doseEl = document.getElementById('bsaTotalDose');
      if (doseEl) {
        doseEl.dataset.numValue = '0';
        doseEl.textContent = '—';
      }
    }
  }
};

window.calculateANC = function() {
  const wbc = parseFloat(document.getElementById('ancWBC').value);
  const segs = parseFloat(document.getElementById('ancSegs').value) || 0;
  const bands = parseFloat(document.getElementById('ancBands').value) || 0;
  const risk = document.getElementById('ancRisk');
  const resEl = document.getElementById('ancResult');

  if (Number.isNaN(wbc)) return;
  if (wbc < 0 || wbc > 1000 || segs < 0 || segs > 100 || bands < 0 || bands > 100 || (segs + bands) > 100) {
    if (resEl) resEl.innerHTML = '— <span class="metric-unit">×10⁹/л</span>';
    risk.innerHTML = '<span style="color:#d97706; font-weight:600;">Проверьте значения:</span> лейкоциты 0–1000×10⁹/л, сумма нейтрофилов (сегм. + пал.) не должна превышать 100%.';
    return;
  }

  const anc = wbc * (segs + bands) / 100;
  animateMetricValue('ancResult', anc, 2, '×10⁹/л');

  if (anc < 0.5) {
    risk.innerHTML = '<span style="color:#e11d48; font-weight:600;">Агранулоцитоз (CTCAE 4) — критический риск инфекций</span>';
  } else if (anc < 1.0) {
    risk.innerHTML = '<span style="color:#d97706; font-weight:600;">Нейтропения 3 степени</span>';
  } else if (anc < 1.5) {
    risk.innerHTML = '<span style="color:#d97706; font-weight:600;">Нейтропения 2 степени</span>';
  } else {
    risk.innerHTML = '<span style="color:#059669; font-weight:600;">Показатели в пределах нормы</span>';
  }
};

// CrCl Gender state & calculation (Cockcroft-Gault)
let crclGender = 'male';

window.setCrClGender = function(gender) {
  crclGender = gender;
  const maleBtn = document.getElementById('genderMale');
  const femaleBtn = document.getElementById('genderFemale');
  if (gender === 'male') {
    maleBtn.classList.add('active');
    femaleBtn.classList.remove('active');
  } else {
    femaleBtn.classList.add('active');
    maleBtn.classList.remove('active');
  }
  calculateCrCl();
};

window.calculateCrCl = function() {
  const age = parseFloat(document.getElementById('crclAge').value);
  const weight = parseFloat(document.getElementById('crclWeight').value);
  const creat = parseFloat(document.getElementById('crclCreatinine').value);
  const advice = document.getElementById('crclAdvice');
  const resEl = document.getElementById('crclResult');

  if (Number.isNaN(age) || Number.isNaN(weight) || Number.isNaN(creat)) return;
  if (age < 18 || age > 110 || weight < 25 || weight > 250 || creat < 15 || creat > 2000) {
    if (resEl) resEl.innerHTML = '— <span class="metric-unit">мл/мин</span>';
    advice.innerHTML = '<span style="color:#d97706; font-weight:600;">Проверьте диапазон:</span> возраст 18–110 лет, вес 25–250 кг, креатинин 15–2000 мкмоль/л.';
    return;
  }

  const k = crclGender === 'male' ? 1.23 : 1.05;
  const crcl = ((140 - age) * weight * k) / creat;

  animateMetricValue('crclResult', crcl, 1, 'мл/мин');

  if (crcl >= 60) {
    advice.innerHTML = '<span style="color:#059669; font-weight:600;">Нормальная функция или лёгкое снижение (ХБП 1–2).</span> Стандартные дозы цитостатиков.';
  } else if (crcl >= 30) {
    advice.innerHTML = '<span style="color:#d97706; font-weight:600;">Умеренное снижение (ХБП 3 ст.).</span> Леналидомид: редукция до 10 мг/сут. Контроль бисфосфонатов.';
  } else if (crcl >= 15) {
    advice.innerHTML = '<span style="color:#e11d48; font-weight:600;">Тяжёлое снижение (ХБП 4 ст.).</span> Леналидомид: 15 мг через день или 5 мг/сут. НМГ строго по анти-Ха.';
  } else {
    advice.innerHTML = '<span style="color:#e11d48; font-weight:700;">Терминальная ХБП / Диализ.</span> Требуется строгая редукция цитостатиков. Леналидомид 5 мг после диализа.';
  }
};

window.calculate4T = function() {
  const t1 = parseInt(document.getElementById('fourT1').value, 10) || 0;
  const t2 = parseInt(document.getElementById('fourT2').value, 10) || 0;
  const t3 = parseInt(document.getElementById('fourT3').value, 10) || 0;
  const t4 = parseInt(document.getElementById('fourT4').value, 10) || 0;

  const total = t1 + t2 + t3 + t4;
  animateMetricValue('fourTScore', total, 0, 'из 8');

  const riskElem = document.getElementById('fourTRisk');
  if (total <= 3) {
    riskElem.innerHTML = '<span style="color:#059669; font-weight:600;">0–3 балла: Низкая вероятность ГИТ (<5%).</span> Гепарин можно продолжать, поиск альтернативных причин тромбоцитопении.';
  } else if (total <= 5) {
    riskElem.innerHTML = '<span style="color:#d97706; font-weight:600;">4–5 баллов: Промежуточная вероятность ГИТ (~14%).</span> Высокая настороженность: рассмотреть отмену гепарина и переход на фондапаринукс.';
  } else {
    riskElem.innerHTML = '<span style="color:#e11d48; font-weight:600;">6–8 баллов: Высокая вероятность ГИТ (>64%)!</span> Немедленно отменить ВСЕ гепарины! Начать фондапаринукс (7.5 мг) или аргатробан. Тромбоциты и варфарин запрещены!';
  }
};

// 5. Расчет индекса массы тела (ИМТ / BMI по ВОЗ)
window.calculateBMI = function() {
  const h = parseFloat(document.getElementById('bmiHeight').value);
  const w = parseFloat(document.getElementById('bmiWeight').value);

  if (h > 0 && w > 0) {
    const heightM = h / 100;
    const bmi = w / (heightM * heightM);
    animateMetricValue('bmiResult', bmi, 1, 'кг/м²');

    const statusElem = document.getElementById('bmiStatus');
    if (bmi <= 16.0) {
      statusElem.innerHTML = '<span style="color:#e11d48; font-weight:600;">Выраженный дефицит массы тела</span> (≤ 16.0 кг/м²)';
    } else if (bmi < 18.5) {
      statusElem.innerHTML = '<span style="color:#d97706; font-weight:600;">Недостаточная (дефицит) массы тела</span> (16.0–18.5 кг/м²)';
    } else if (bmi < 25.0) {
      statusElem.innerHTML = '<span style="color:#059669; font-weight:600;">Нормальная масса тела</span> (18.5–25.0 кг/м²)';
    } else if (bmi < 30.0) {
      statusElem.innerHTML = '<span style="color:#d97706; font-weight:600;">Избыточная масса тела (предожирение)</span> (25.0–30.0 кг/м²)';
    } else if (bmi < 35.0) {
      statusElem.innerHTML = '<span style="color:#ea580c; font-weight:600;">Ожирение I степени</span> (30.0–35.0 кг/м²)';
    } else if (bmi < 40.0) {
      statusElem.innerHTML = '<span style="color:#dc2626; font-weight:600;">Ожирение II степени</span> (35.0–40.0 кг/м²)';
    } else {
      statusElem.innerHTML = '<span style="color:#991b1b; font-weight:700;">Ожирение III степени</span> (≥ 40.0 кг/м²)';
    }
  } else {
    animateMetricValue('bmiResult', 0, 1, 'кг/м²');
    document.getElementById('bmiStatus').textContent = 'Введите рост и вес для расчета';
  }
};

// 6. Шкала Хорана (Khorana Score)
window.calculateKhorana = function() {
  const cancer = parseInt(document.getElementById('khoranaCancer').value, 10) || 0;
  const plt = document.getElementById('khoranaPlt').checked ? 1 : 0;
  const wbc = document.getElementById('khoranaWbc').checked ? 1 : 0;
  const hb = document.getElementById('khoranaHb').checked ? 1 : 0;
  const bmi = document.getElementById('khoranaBmi').checked ? 1 : 0;

  const total = cancer + plt + wbc + hb + bmi;
  animateMetricValue('khoranaScore', total, 0, 'из 6');

  const riskElem = document.getElementById('khoranaRisk');
  if (total === 0) {
    riskElem.innerHTML = '<span style="color:#059669; font-weight:600;">0 баллов: Низкий риск ВТЭО (1.5%).</span> Медикаментозная тромбопрофилактика не показана.';
  } else if (total === 1) {
    riskElem.innerHTML = '<span style="color:#d97706; font-weight:600;">1 балл: Промежуточный риск (3.8%).</span> Рутинная профилактика не требуется. Динамическое наблюдение.';
  } else if (total === 2) {
    riskElem.innerHTML = '<span style="color:#d97706; font-weight:600;">2 балла: Умеренный риск ВТЭО (4.8%).</span> Рассмотреть медикаментозную тромбопрофилактику (ПОАК / НМГ) при низком риске кровотечений (ASCO).';
  } else {
    riskElem.innerHTML = '<span style="color:#e11d48; font-weight:600;">≥ 3 баллов: Высокий риск ВТЭО (6.7–7.1%)!</span> Рекомендована медикаментозная тромбопрофилактика (ПОАК: апиксабан 2.5 мг 2 р/сут, ривароксабан 10 мг/сут или НМГ) при отсутствии высокого риска кровотечений (RUSSCO / ASCO).';
  }
};

// 7. Пересмотренная Женевская шкала вероятности ТЭЛА (Revised Geneva Score)
window.calculateGeneva = function() {
  const age = document.getElementById('genevaAge').checked ? 1 : 0;
  const priorVTE = document.getElementById('genevaPriorVTE').checked ? 3 : 0;
  const surgery = document.getElementById('genevaSurgery').checked ? 2 : 0;
  const malignancy = document.getElementById('genevaMalignancy').checked ? 2 : 0;
  const limbPain = document.getElementById('genevaLimbPain').checked ? 3 : 0;
  const hemoptysis = document.getElementById('genevaHemoptysis').checked ? 2 : 0;
  const hr = parseInt(document.getElementById('genevaHR').value, 10) || 0;
  const dVTsign = document.getElementById('genevaDVTSign').checked ? 4 : 0;

  const total = age + priorVTE + surgery + malignancy + limbPain + hemoptysis + hr + dVTsign;
  animateMetricValue('genevaScore', total, 0, 'баллов');

  const riskElem = document.getElementById('genevaRisk');
  if (total <= 3) {
    riskElem.innerHTML = '<span style="color:#059669; font-weight:600;">0–3 балла: Низкая вероятность ТЭЛА (~8%).</span> Рекомендовано: определение уровня D-димера. При отрицательном результате ТЭЛА исключена без КТ.';
  } else if (total <= 10) {
    riskElem.innerHTML = '<span style="color:#d97706; font-weight:600;">4–10 баллов: Промежуточная вероятность (~28%).</span> Рекомендовано: высокочувствительный D-димер или прямая КТ-ангиопульмонография.';
  } else {
    riskElem.innerHTML = '<span style="color:#e11d48; font-weight:600;">≥ 11 баллов: Высокая вероятность ТЭЛА (>74%)!</span> Показана экстренная КТ-ангиопульмонография немедленно (минуя D-димер) и начало антикоагулянтной терапии.';
  }
};

// 8. Шкала IMPEDE VTE (Multiple Myeloma)
window.calculateIMPEDE = function() {
  const imid = document.getElementById('impedeImid').checked ? 4 : 0;
  const bmi = document.getElementById('impedeBmi').checked ? 1 : 0;
  const fracture = document.getElementById('impedeFracture').checked ? 4 : 0;
  const esa = document.getElementById('impedeEsa').checked ? 1 : 0;
  const dox = document.getElementById('impedeDox')?.checked ? 3 : 0;
  const steroidDox = parseInt(document.getElementById('impedeSteroidDox').value, 10) || 0;
  const asian = document.getElementById('impedeAsian').checked ? -3 : 0;
  const vte = document.getElementById('impedeVTE').checked ? 5 : 0;
  const cvc = document.getElementById('impedeCVC').checked ? 2 : 0;
  const proph = parseInt(document.getElementById('impedeProphylaxis').value, 10) || 0;

  const total = imid + bmi + fracture + esa + dox + steroidDox + asian + vte + cvc + proph;
  animateMetricValue('impedeScore', total, 0, 'баллов');

  const riskElem = document.getElementById('impedeRisk');
  if (total <= 3) {
    riskElem.innerHTML = '<span style="color:#059669; font-weight:600;">≤ 3 баллов: Низкий риск ВТЭО (<5%).</span> Рекомендован Аспирин (81–325 мг/сут) при терапии IMiD (по NCCN / IMWG).';
  } else if (total <= 7) {
    riskElem.innerHTML = '<span style="color:#d97706; font-weight:600;">4–7 баллов: Промежуточный риск (8–10%).</span> Показана фармакологическая тромбопрофилактика: профилактический НМГ (эноксапарин 40 мг п/к) или ПОАК (апиксабан 2.5 мг 2 р/сут, ривароксабан 10 мг/сут).';
  } else {
    riskElem.innerHTML = '<span style="color:#e11d48; font-weight:600;">≥ 8 баллов: Высокий риск ВТЭО (>15%)!</span> Обязательна антикоагулянтная тромбопрофилактика (НМГ или ПОАК) на весь период активной терапии иммуномодуляторами/дексаметазоном.';
  }
};

// ==========================================================================
// Toast Notification Helper
// ==========================================================================
let toastTimer = null;
function showToast(text, duration = 2800) {
  const el = document.getElementById('toastPopup');
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, duration);
}

// ==========================================================================
// Custom Materials Module (Upload & Manage PDFs)
// ==========================================================================
let customMaterialsInitialized = false;
let pendingUploadFile = null;
let pendingFileInfo = null;

async function renderCustomMaterialsList() {
  const container = document.getElementById('customMaterialsList');
  if (!container) return;
  const list = await getAllCustomMaterials();
  if (!list.length) {
    container.innerHTML = `<div style="text-align: center; color: var(--text-muted); padding: 16px 0; font-size: 0.85rem;">Пока нет загруженных материалов</div>`;
    return;
  }

  container.innerHTML = list.map((item) => {
    const fmt = item.format || 'pdf';
    const fmtBadge = getFormatBadgeLabel(fmt);
    const secName = item.section === 'books'
      ? 'Учебники'
      : (item.section === 'emergency'
        ? 'Протоколы'
        : (item.section === 'cr-rf' ? 'Клинрекомендации' : 'Мои материалы'));

    return `
      <div class="custom-doc-item" data-custom-id="${item.id}" style="cursor: pointer;" title="Нажмите для чтения">
        ${(typeof item.thumbnail === 'string' && item.thumbnail.startsWith('data:image/'))
          ? `<img class="custom-doc-thumb" src="${escapeHtml(item.thumbnail)}" alt="">`
          : `<div class="custom-doc-thumb">${fmtBadge}</div>`
        }
        <div class="custom-doc-meta">
          <div class="custom-doc-title">${escapeHtml(item.title)}</div>
          <div class="custom-doc-sub">
            <span class="custom-doc-badge custom-doc-badge--format">${fmtBadge}</span>
            <span class="custom-doc-badge custom-doc-badge--section">${secName}</span>
            <span>${escapeHtml(item.category || '')} · ${formatFileSize(item.size)}</span>
          </div>
        </div>
        <button type="button" class="custom-doc-delete-btn" data-delete-custom="${item.id}" title="Удалить документ">
          <svg viewBox="0 0 20 20" fill="currentColor" width="18" height="18"><path fill-rule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clip-rule="evenodd"/></svg>
        </button>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.custom-doc-item').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-delete-custom]')) return;
      const id = row.getAttribute('data-custom-id');
      const item = catalogData.find((a) => a.id === id);
      if (item && reader) {
        document.getElementById('customUploadSheet')?.classList.remove('open');
        reader.open(item);
      }
    });
  });

  container.querySelectorAll('[data-delete-custom]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-delete-custom');
      const ok = confirm('Удалить этот документ из локального хранилища?');
      if (!ok) return;
      await deleteCustomMaterial(id);
      catalogData = catalogData.filter((a) => a.id !== id);
      searchEngine.loadData(catalogData);
      renderBookFilters();
      if (currentTab === 'search') {
        if (activeBookFilter === 'my-materials') {
          const remaining = catalogData.filter((a) => a.source?.book_id === 'my-materials' || a.targetSection === 'my-materials');
          if (remaining.length === 0) {
            setActiveBookFilter('all');
          } else {
            performSearch();
          }
        } else if (navLevel === 'books') {
          renderBookTiles();
        } else if (navLevel === 'my-materials') {
          renderMyMaterialsTiles();
        } else {
          renderSectionTiles();
        }
      }
      renderCustomMaterialsList();
      showToast('Документ удален');
    });
  });
}

function initCustomMaterialsModule() {
  if (customMaterialsInitialized) return;
  customMaterialsInitialized = true;

  const uploadSheet = document.getElementById('customUploadSheet');
  const uploadClose = document.getElementById('customUploadClose');
  const dropZone = document.getElementById('customDropZone');
  const fileInput = document.getElementById('customFileInput');
  const chooseFileBtn = document.getElementById('customChooseFileBtn');
  const uploadForm = document.getElementById('customUploadForm');
  const titleInput = document.getElementById('customTitleInput');
  const sectionSelect = document.getElementById('customSectionSelect');
  const categorySelect = document.getElementById('customCategorySelect');
  const submitBtn = document.getElementById('customSubmitUploadBtn');
  const cancelBtn = document.getElementById('customCancelUploadBtn');
  const statusEl = document.getElementById('customUploadStatus');

  const openSheet = () => {
    renderCustomMaterialsList();
    uploadSheet?.classList.add('open');
  };

  document.getElementById('openUploadSheetBtn')?.addEventListener('click', openSheet);
  uploadClose?.addEventListener('click', () => uploadSheet?.classList.remove('open'));

  const handleSelectedFile = async (file) => {
    if (!file) return;
    const name = file.name.toLowerCase();
    const isSupported = name.endsWith('.pdf') || name.endsWith('.fb2') || name.endsWith('.md') || name.endsWith('.markdown') || name.endsWith('.txt') || file.type.includes('pdf') || file.type.includes('fictionbook') || file.type.includes('xml') || file.type.includes('markdown') || file.type.includes('text');
    if (!isSupported) {
      alert('Пожалуйста, выберите файл в формате PDF, FB2, Markdown (.md) или TXT');
      return;
    }
    pendingUploadFile = file;
    const format = detectFileFormat(file);
    if (!format) {
      alert('Пожалуйста, выберите файл в поддерживаемом формате: PDF, FB2, Markdown (.md) или TXT');
      return;
    }
    const fmtBadge = getFormatBadgeLabel(format);

    let displayTitle = file.name.replace(/\.[^/.]+$/, '');
    pendingFileInfo = null;
    try {
      pendingFileInfo = await inspectCustomFile(file);
      if (pendingFileInfo && pendingFileInfo.title) {
        displayTitle = pendingFileInfo.title;
      }
    } catch (_) {}

    if (titleInput) titleInput.value = displayTitle;
    if (dropZone) dropZone.style.display = 'none';
    if (uploadForm) uploadForm.style.display = 'block';
    uploadSheet?.querySelector('.reader-sheet-card')?.scrollTo(0, 0);

    if (format === 'fb2' && sectionSelect && sectionSelect.value === 'my-materials') {
      sectionSelect.value = 'books';
    }

    const pagesCount = pendingFileInfo?.numPages || 1;
    const pagesLabel = `${pagesCount} ${pluralForm(pagesCount, ['страница', 'страницы', 'страниц'])}`;
    if (statusEl) statusEl.textContent = `Выбран файл (${fmtBadge}): ${file.name} (${formatFileSize(file.size)}, ${pagesLabel})`;
  };

  chooseFileBtn?.addEventListener('click', () => fileInput?.click());
  dropZone?.addEventListener('click', (e) => {
    if (e.target !== chooseFileBtn && e.target !== fileInput) fileInput?.click();
  });

  fileInput?.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      handleSelectedFile(e.target.files[0]);
    }
  });

  if (dropZone) {
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('dragover');
    });
    dropZone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dropZone.classList.remove('dragover');
    });
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('dragover');
      if (e.dataTransfer?.files && e.dataTransfer.files[0]) {
        handleSelectedFile(e.dataTransfer.files[0]);
      }
    });
  }

  cancelBtn?.addEventListener('click', () => {
    pendingUploadFile = null;
    pendingFileInfo = null;
    if (fileInput) fileInput.value = '';
    if (uploadForm) uploadForm.style.display = 'none';
    if (dropZone) dropZone.style.display = 'flex';
    if (statusEl) statusEl.textContent = '';
  });

  uploadForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingUploadFile) return;
    if (importInProgress || recognizingPdfId) {
      showToast('Дождитесь окончания текущей обработки');
      return;
    }
    importInProgress = true;

    const fileToImport = pendingUploadFile;
    const titleVal = (titleInput?.value || pendingFileInfo?.title || fileToImport.name.replace(/\.[^/.]+$/, '').replace(/_/g, ' ')).trim();
    const categoryVal = categorySelect?.value;
    const sectionVal = sectionSelect?.value || 'my-materials';
    const infoVal = pendingFileInfo;

    pendingUploadFile = null;
    pendingFileInfo = null;
    if (fileInput) fileInput.value = '';
    if (uploadForm) uploadForm.style.display = 'none';
    if (dropZone) dropZone.style.display = 'flex';
    if (statusEl) statusEl.textContent = '';

    uploadSheet?.classList.remove('open');
    if (submitBtn) submitBtn.disabled = true;

    const indicator = showUploadProgress(titleVal);
    indicator.update({ percent: 0, stage: 'Подготовка файла…' });
    let savedWithoutServerIndex = false;
    try {
      const rec = await importCustomDocument({
        file: fileToImport,
        title: titleVal,
        category: categoryVal,
        section: sectionVal,
        cachedInfo: infoVal,
        onProgress: (progress) => {
          if (progress.phase === 'fallback') savedWithoutServerIndex = true;
          indicator.update(progress);
        },
      });

      const catalogItems = customMaterialToCatalogItems(rec);
      catalogData.unshift(...catalogItems);
      searchEngine.loadData(catalogData);
      renderBookFilters();
      if (currentTab === 'search') {
        if (navLevel === 'books') {
          renderBookTiles();
        } else if (navLevel === 'my-materials') {
          renderMyMaterialsTiles();
        } else if (activeBookFilter === 'my-materials' || activeBookFilter === rec.section) {
          performSearch();
        } else {
          renderSectionTiles();
        }
      }
      await renderCustomMaterialsList();

      showToast(savedWithoutServerIndex
        ? `Документ «${rec.title}» сохранён без серверного распознавания`
        : `✓ Документ «${rec.title}» готов!`);
    } catch (err) {
      showToast(`⚠ Ошибка: ${err?.message || 'не удалось загрузить'}`);
    } finally {
      indicator.close();
      importInProgress = false;
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

// iOS Keyboard & Viewport stabilizer: предотвращает смещение виртуальной клавиатуры и сбои visualViewport
if (typeof window !== 'undefined') {
  const isInputTarget = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA');

  window.addEventListener('focusin', (e) => {
    if (isInputTarget(e.target)) {
      document.body.classList.add('keyboard-open');
    }
  });

  window.addEventListener('focusout', (e) => {
    if (isInputTarget(e.target)) {
      document.body.classList.remove('keyboard-open');
      // Сброс залипания скролла WebKit после закрытия клавиатуры
      setTimeout(() => {
        window.scrollTo({ top: window.scrollY, behavior: 'instant' });
      }, 80);
    }
  });

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      if (window.visualViewport.height >= window.innerHeight * 0.9) {
        document.body.classList.remove('keyboard-open');
      }
    });
  }
}

let catalogCacheReady;
const appReady = init();
