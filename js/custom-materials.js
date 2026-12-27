// ==========================================================================
// Модуль загрузки и управления собственными материалами (PDF, FB2, Markdown, TXT)
// Хранение в IndexedDB, привязка к разделам (Мои материалы, Учебники, Протоколы, Клинрекомендации)
// ==========================================================================

import {
  saveCustomMaterial,
  updateCustomMaterial,
  getCustomMaterial,
  getAllCustomMaterials,
  deleteCustomMaterial,
} from './storage.js';

let pdfJsLibPromise = null;
async function getPdfJs() {
  if (pdfJsLibPromise) return pdfJsLibPromise;
  pdfJsLibPromise = (async () => {
    const mod = await import('./vendor/pdf.min.mjs');
    const lib = mod.default || mod;
    lib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).toString();
    return lib;
  })();
  return pdfJsLibPromise;
}

export function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '0 МБ';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(mb >= 10 ? 0 : 1)} МБ`;
  const kb = Math.max(1, Math.round(bytes / 1024));
  return `${kb} КБ`;
}

// Декодирование XML с поддержкой кодировок (windows-1251, utf-8, koi8-r)
export async function readXmlTextWithEncoding(blobOrFile) {
  const buf = await blobOrFile.arrayBuffer();
  const headerBytes = new Uint8Array(buf.slice(0, 250));
  const headerAscii = String.fromCharCode(...headerBytes);
  const encMatch = headerAscii.match(/<\?xml[^>]+encoding=["']([^"']+)["']/i);
  let encoding = 'utf-8';
  if (encMatch && encMatch[1]) {
    const declared = encMatch[1].toLowerCase().trim();
    if (declared.includes('1251') || declared === 'windows-1251' || declared === 'cp1251') {
      encoding = 'windows-1251';
    } else if (declared.includes('koi8')) {
      encoding = 'koi8-r';
    } else if (declared.includes('iso-8859-5')) {
      encoding = 'iso-8859-5';
    }
  }
  try {
    const decoder = new TextDecoder(encoding);
    return decoder.decode(buf);
  } catch (e) {
    const fallback = new TextDecoder('utf-8');
    return fallback.decode(buf);
  }
}

// Определение формата файла по имени и MIME-типу
export function detectFileFormat(file) {
  const name = (file?.name || '').toLowerCase();
  if (name.endsWith('.pdf') || file?.type === 'application/pdf') return 'pdf';
  if (name.endsWith('.fb2') || file?.type.includes('fictionbook') || file?.type.includes('xml')) return 'fb2';
  if (name.endsWith('.md') || name.endsWith('.markdown')) return 'markdown';
  if (name.endsWith('.txt') || file?.type === 'text/plain') return 'txt';
  return null;
}

export function getFormatBadgeLabel(format) {
  if (format === 'pdf') return 'PDF';
  if (format === 'fb2') return 'FB2';
  if (format === 'markdown') return 'Markdown';
  if (format === 'txt') return 'Текст';
  return 'Документ';
}

// Определение метаданных в зависимости от формата
export async function inspectCustomFile(file) {
  const format = detectFileFormat(file);
  if (!format) {
    throw new Error('Неподдерживаемый формат файла. Поддерживаются PDF, FB2, Markdown (.md) и TXT.');
  }

  if (format === 'pdf') {
    let pdf = null;
    let blobUrl = null;
    try {
      const pdfjsLib = await getPdfJs();
      // Потоковый Blob URL вместо file.arrayBuffer() для надёжности и предотвращения OOM на файлах 15-50+ МБ
      blobUrl = URL.createObjectURL(file);
      pdf = await pdfjsLib.getDocument(blobUrl).promise;
      const numPages = Number(pdf.numPages) || 1;

      let thumbnail = null;
      try {
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 0.5 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext('2d', { alpha: false });
        await page.render({ canvasContext: ctx, viewport }).promise;
        thumbnail = canvas.toDataURL('image/webp', 0.8);
        canvas.width = 1;
        canvas.height = 1;
      } catch (renderErr) {
        console.warn('Could not generate PDF thumbnail:', renderErr);
      }

      return { format, numPages, thumbnail, title: file.name.replace(/\.[^/.]+$/, '').replace(/_/g, ' ') };
    } catch (err) {
      console.error('PDF inspection failed:', err);
      return { format: 'pdf', numPages: 1, thumbnail: null, title: file.name.replace(/\.[^/.]+$/, '').replace(/_/g, ' ') };
    } finally {
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
      }
      if (pdf) {
        try { pdf.destroy(); } catch (_) {}
      }
    }
  }

  if (format === 'fb2') {
    try {
      const text = await readXmlTextWithEncoding(file);
      const parser = new DOMParser();
      const doc = parser.parseFromString(text, 'application/xml');

      // Название книги
      const titleEl = doc.querySelector('title-info > book-title');
      const bookTitle = titleEl ? titleEl.textContent.trim() : file.name.replace(/\.[^/.]+$/, '');

      // Обложка FB2
      let thumbnail = null;
      const coverImage = doc.querySelector('title-info > coverpage > image');
      if (coverImage) {
        const href = (coverImage.getAttribute('l:href') || coverImage.getAttribute('href') || '').replace(/^#/, '');
        if (href) {
          const binaryEl = doc.getElementById(href) || [...doc.querySelectorAll('binary')].find((b) => b.getAttribute('id') === href);
          if (binaryEl) {
            const rawType = (binaryEl.getAttribute('content-type') || 'image/jpeg').trim();
            const safeType = /^image\/(jpeg|jpg|png|webp|gif)$/i.test(rawType) ? rawType : 'image/jpeg';
            const b64 = (binaryEl.textContent || '').replace(/[^A-Za-z0-9+/=]/g, '');
            if (b64) thumbnail = `data:${safeType};base64,${b64}`;
          }
        }
      }

      // Примерная длина в "страницах" (~2000 знаков на страницу)
      const numPages = Math.max(1, Math.round(text.length / 2000));
      return { format: 'fb2', numPages, thumbnail, title: bookTitle };
    } catch (err) {
      console.error('FB2 inspection failed:', err);
      return { format: 'fb2', numPages: 1, thumbnail: null, title: file.name.replace(/\.[^/.]+$/, '') };
    }
  }

  // Markdown или обычный текст
  try {
    const text = await file.text();
    let detectedTitle = '';
    const match = text.match(/^#\s+(.+)$/m);
    if (match) detectedTitle = match[1].trim();
    if (!detectedTitle) detectedTitle = file.name.replace(/\.[^/.]+$/, '');

    const numPages = Math.max(1, Math.round(text.length / 2500));
    return {
      format: format === 'markdown' ? 'markdown' : 'txt',
      numPages,
      thumbnail: null,
      title: detectedTitle,
      snippet: text.slice(0, 300),
    };
  } catch (err) {
    return { format: 'markdown', numPages: 1, thumbnail: null, title: file.name.replace(/\.[^/.]+$/, '') };
  }
}

const PDF_UPLOAD_TIMEOUT_MS = 300_000;
const PDF_REQUEST_TIMEOUT_MS = 20_000;
const PDF_STALL_TIMEOUT_MS = 120_000;

// Проверка, содержит ли извлечённый текст читаемую кириллицу/латиницу
// (совпадает с эвристикой backend/main.py).
export function isReadableText(text) {
  const cleaned = String(text || '').replace(/\s+/g, '');
  if (cleaned.length < 40) return false;
  const cyr = (cleaned.match(/[А-Яа-яЁё]/g) || []).length;
  const lat = (cleaned.match(/[A-Za-z]/g) || []).length;
  const goodRatio = (cyr + lat) / Math.max(1, cleaned.length);
  return goodRatio >= 0.55 && (cyr >= 20 || lat >= 40);
}

// Собирает текст страницы из PDF.js TextContent с сохранением переводов строк
// (важно для распознавания печатного оглавления на первых страницах).
function textContentToLines(content) {
  const items = Array.isArray(content?.items) ? content.items : [];
  let out = '';
  let lastY = null;
  for (const item of items) {
    const str = typeof item?.str === 'string' ? item.str : '';
    const y = Array.isArray(item?.transform) ? Number(item.transform[5]) : null;
    if (out && y !== null && lastY !== null && Math.abs(y - lastY) > 2) {
      if (!out.endsWith('\n')) out += '\n';
    } else if (out && str && !/\s$/.test(out) && !/^\s/.test(str)) {
      out += ' ';
    }
    out += str;
    if (item?.hasEOL && !out.endsWith('\n')) out += '\n';
    if (y !== null) lastY = y;
  }
  return out;
}

// Извлекает главы верхнего уровня из встроенного оглавления (PDF Outline).
async function extractChaptersFromOutline(pdf, totalPages) {
  try {
    let outline = await pdf.getOutline();
    if (!Array.isArray(outline) || outline.length === 0) return [];
    // Если всё оглавление обёрнуто в один корневой пункт (часто название книги), спускаемся на уровень ниже
    if (outline.length === 1 && Array.isArray(outline[0]?.items) && outline[0].items.length >= 2) {
      outline = outline[0].items;
    }

    const topEntries = [];
    const seenStarts = new Set();
    for (const entry of outline) {
      const cleanTitle = String(entry?.title || '').replace(/\s+/g, ' ').trim();
      if (!cleanTitle || !entry?.dest) continue;
      try {
        const dest = typeof entry.dest === 'string'
          ? await pdf.getDestination(entry.dest)
          : entry.dest;
        if (!Array.isArray(dest) || !dest[0]) continue;
        const pageIndex = await pdf.getPageIndex(dest[0]);
        const p = Math.max(1, Math.min(totalPages, Number(pageIndex) + 1));
        if (seenStarts.has(p)) continue;
        seenStarts.add(p);
        topEntries.push({ title: cleanTitle, start: p });
      } catch (_) {
        // Пропускаем битые закладки, не прерывая разбор остальных
      }
    }

    topEntries.sort((a, b) => a.start - b.start);
    if (topEntries.length < 2) return [];
    return topEntries.map((entry, idx) => {
      const nextStart = idx + 1 < topEntries.length ? topEntries[idx + 1].start : totalPages + 1;
      return {
        title: entry.title,
        start: entry.start,
        end: Math.max(entry.start, nextStart - 1),
      };
    });
  } catch (_) {
    return [];
  }
}

// Резервный разбор печатного оглавления на первых страницах PDF.
export function extractChaptersFromText(firstPagesRaw, totalPages) {
  const pat = /^\s*(?:(\d{1,2}\.\d{1,2}\.?)\s+)?([^\d\n]{4,95}?)\s*(?:\.{2,}|…+|\s{2,}|\s)\s*(\d{1,4})\s*$/;
  const candidates = [];
  const seenPages = new Set();

  for (const pageText of firstPagesRaw || []) {
    for (const line of String(pageText || '').split(/\r?\n/)) {
      const cleanLine = line.replace(/\s+/g, ' ').trim();
      if (cleanLine.length < 8 || cleanLine.length > 130) continue;
      const m = pat.exec(cleanLine);
      if (!m) continue;
      const [, numPrefix, rawTitle, pageStr] = m;
      const p = Number(pageStr);
      if (!p || p < 1 || p > totalPages || seenPages.has(p)) continue;
      let title = (numPrefix ? `${numPrefix} ${rawTitle}` : rawTitle).trim();
      title = title.replace(/[\s.…·•\-–—]+$/, '').trim();
      if (title.length < 4 || !/[А-Яа-яЁёA-Za-z]{3,}/.test(title)) continue;
      seenPages.add(p);
      candidates.push({ title, start: p });
    }
  }

  if (candidates.length < 3) return [];
  const filtered = [];
  let lastP = 0;
  for (const c of candidates) {
    if (c.start >= lastP) {
      filtered.push(c);
      lastP = c.start;
    }
  }
  if (filtered.length < 3) return [];

  return filtered.map((entry, idx) => {
    const nextStart = idx + 1 < filtered.length ? filtered[idx + 1].start : totalPages + 1;
    return {
      title: entry.title,
      start: entry.start,
      end: Math.max(entry.start, nextStart - 1),
    };
  });
}

// Локальный парсинг текстовых PDF прямо через PDF.js (без Cloud.ru и интернета).
// Если текстовый слой отсутствует (скан), возвращает { needsOcr: true, pages }.
export async function parsePdfLocally(fileOrBlob, onProgress) {
  let pdf = null;
  let blobUrl = null;
  const startedAt = performance.now();

  const notify = (payload) => {
    if (typeof onProgress === 'function') onProgress(payload);
  };

  try {
    notify({ phase: 'local-parse', percent: 2, stage: 'Проверка текстового слоя PDF…' });
    const pdfjsLib = await getPdfJs();
    blobUrl = URL.createObjectURL(fileOrBlob);
    pdf = await pdfjsLib.getDocument(blobUrl).promise;

    const totalPages = Number(pdf.numPages) || 0;
    if (totalPages === 0) return null;

    // Быстрая проверка 1, 3, 5 и средней страниц — чтобы не тратить время на сканы
    const samplePages = [...new Set([1, 3, 5, Math.floor(totalPages / 2) + 1].filter((p) => p >= 1 && p <= totalPages))].sort((a, b) => a - b);
    let sampleText = '';
    for (const pNum of samplePages) {
      const page = await pdf.getPage(pNum);
      try {
        const content = await page.getTextContent();
        sampleText += `${textContentToLines(content)}\n`;
      } finally {
        try { page.cleanup(); } catch (_) {}
      }
    }

    if (!isReadableText(sampleText)) {
      return { needsOcr: true, pages: totalPages };
    }

    notify({ phase: 'local-parse', percent: 6, currentPage: 0, totalPages, stage: 'Анализ структуры и оглавления…' });
    let chapters = await extractChaptersFromOutline(pdf, totalPages);

    const searchPages = [];
    const firstPagesRaw = [];
    let readablePages = 0;

    for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
      const page = await pdf.getPage(pageNum);
      let rawText = '';
      try {
        const content = await page.getTextContent();
        rawText = textContentToLines(content);
      } finally {
        try { page.cleanup(); } catch (_) {}
      }

      if (isReadableText(rawText)) readablePages += 1;
      if (pageNum <= 8) firstPagesRaw.push(rawText);

      const cleanText = rawText.replace(/\s+/g, ' ').trim();
      searchPages.push({ page: pageNum, text: cleanText });

      if (pageNum === 1 || pageNum === totalPages || pageNum % 2 === 0) {
        const elapsedSec = Math.max(0, (performance.now() - startedAt) / 1000);
        const rate = pageNum / Math.max(0.2, elapsedSec);
        const etaSec = pageNum < totalPages ? Math.round((totalPages - pageNum) / rate) : 0;
        const pct = Math.min(95, Math.max(6, Math.round(6 + (pageNum / totalPages) * 89)));
        notify({
          phase: 'local-parse',
          percent: pct,
          currentPage: pageNum,
          totalPages,
          elapsedSec: Math.round(elapsedSec),
          etaSec,
          stage: 'Локальная индексация страниц',
        });
      }

      // Короткая уступка циклу событий, чтобы интерфейс и прогресс оставались плавными
      if (pageNum % 5 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    // Если почти весь документ оказался без читаемого текста (гибридный скан), отдаём на OCR
    if (totalPages >= 4 && readablePages / totalPages < 0.25) {
      return { needsOcr: true, pages: totalPages, partialSearchPages: searchPages, partialChapters: chapters };
    }

    if (chapters.length < 2) {
      chapters = extractChaptersFromText(firstPagesRaw, totalPages);
    }

    return {
      needsOcr: false,
      pages: totalPages,
      search_pages: searchPages,
      chapters,
      usedOcr: false,
      parsedLocally: true,
    };
  } catch (err) {
    console.warn('Local PDF.js parsing failed, falling back to server:', err);
    return null;
  } finally {
    if (blobUrl) {
      try { URL.revokeObjectURL(blobUrl); } catch (_) {}
    }
    if (pdf) {
      try { pdf.destroy(); } catch (_) {}
    }
  }
}

async function readPdfJobJson(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PDF_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(path, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function uploadPdfStartXhr(form, onUploadProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/process-pdf/start');
    xhr.responseType = 'json';
    xhr.timeout = PDF_UPLOAD_TIMEOUT_MS;
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && typeof onUploadProgress === 'function') {
        // Upload is the first part of the complete job. Keep the overall
        // percentage monotonic so it does not jump from 99% back to 1%
        // when server-side OCR starts.
        const uploadPct = Math.min(30, Math.round((ev.loaded / ev.total) * 30));
        onUploadProgress({
          phase: 'upload',
          percent: uploadPct,
          stage: `Отправка файла на сервер: ${Math.round((ev.loaded / ev.total) * 100)}%`,
        });
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response?.job_id) {
        resolve(xhr.response);
      } else {
        reject(new Error(`HTTP ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error('Network error'));
    xhr.ontimeout = () => reject(new Error('Upload timed out'));
    xhr.onabort = () => reject(new Error('Upload aborted'));
    xhr.send(form);
  });
}

async function processPdfOnServer(file, title, onStatus, onProgress) {
  try {
    const notify = (payload) => {
      if (typeof onProgress === 'function') onProgress(payload);
      if (typeof onStatus === 'function' && payload?.stage) onStatus(payload.stage);
    };
    notify({ phase: 'upload', percent: 0, stage: 'Подготовка отправки…' });

    const form = new FormData();
    const filename = file.name || 'document.pdf';
    form.append('file', file, /\.pdf$/i.test(filename) ? filename : `${filename}.pdf`);
    form.append('title', title || '');
    form.append('compress', 'false');
    form.append('include_pdf', 'false');

    const { job_id: jobId } = await uploadPdfStartXhr(form, notify);

    let lastProgress = '';
    let lastProgressAt = performance.now();
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const st = await readPdfJobJson(`/api/process-pdf/status/${jobId}`);
      const progress = JSON.stringify([st.status, st.percent, st.current_page, st.stage]);
      const now = performance.now();
      if (progress !== lastProgress) {
        lastProgress = progress;
        lastProgressAt = now;
      } else if (now - lastProgressAt >= PDF_STALL_TIMEOUT_MS) {
        throw new Error('PDF processing stalled');
      }

      const processPct = Math.max(0, Math.min(100, Number(st.percent) || 0));
      // Reserve 30% for upload and 65% for OCR/indexing. The final 5%
      // is used for assembling and saving the result.
      const overallPct = 30 + Math.round(processPct * 0.65);
      notify({
        phase: 'process',
        percent: overallPct,
        currentPage: Number(st.current_page) || 0,
        totalPages: Number(st.total_pages) || 0,
        elapsedSec: Number(st.elapsed_sec) || 0,
        etaSec: st.eta_sec != null ? Number(st.eta_sec) : null,
        queuePosition: Number(st.queue_position) || 0,
        queueActive: Number(st.queue_active) || 0,
        queueLimit: Number(st.queue_limit) || 0,
        stage: st.stage || 'Обработка PDF…',
      });

      if (st.status === 'error') {
        throw new Error(st.error || 'Ошибка обработки PDF');
      }
      if (st.status === 'done') {
        break;
      }
    }

    notify({ phase: 'saving', percent: 98, stage: 'Подготовка результата…' });
    const data = await readPdfJobJson(`/api/process-pdf/result/${jobId}`);
    if (!data || !Array.isArray(data.search_pages)) return null;

    return {
      pages: Number(data.pages) || data.search_pages.length || 1,
      search_pages: data.search_pages,
      chapters: Array.isArray(data.chapters) ? data.chapters : [],
      usedOcr: Boolean(data.used_ocr),
    };
  } catch (err) {
    console.warn('Server PDF processing unavailable, saving locally:', err);
    return null;
  }
}

export async function recognizeSavedPdf(id, onProgress) {
  const record = await getCustomMaterial(id);
  if (!record?.blob) throw new Error('PDF больше не находится в локальном хранилище');

  // Сначала пробуем проиндексировать текстовый слой локально через PDF.js
  const localResult = await parsePdfLocally(record.blob, onProgress);
  if (localResult && !localResult.needsOcr) {
    onProgress?.({ phase: 'saving', percent: 99, stage: 'Сохранение поискового индекса…' });
    return updateCustomMaterial(id, {
      pages: localResult.pages,
      search_pages: localResult.search_pages,
      chapters: localResult.chapters,
      usedOcr: false,
      parsedLocally: true,
      pdfIndexed: true,
      keepWholePdf: true,
    });
  }

  // Если текстового слоя нет (скан), отправляем на серверный OCR
  onProgress?.({ phase: 'upload', percent: 2, stage: 'Текстовый слой не найден — отправка на OCR…' });
  const result = await processPdfOnServer(record.blob, record.title, null, onProgress);
  if (!result) throw new Error('Сервер не обработал PDF. Попробуйте позже.');
  onProgress?.({ percent: 99, stage: 'Сохранение поискового индекса…' });
  return updateCustomMaterial(id, {
    pages: result.pages,
    search_pages: result.search_pages,
    chapters: result.chapters,
    usedOcr: result.usedOcr,
    parsedLocally: false,
    pdfIndexed: true,
    keepWholePdf: true,
  });
}

// Добавление пользовательского документа в IndexedDB
export async function importCustomDocument({ file, title, category, section, cachedInfo, onStatus, onProgress }) {
  if (!file) throw new Error('Файл не выбран');
  const info = cachedInfo || await inspectCustomFile(file);
  const cleanTitle = (title || info.title || file.name.replace(/\.[^/.]+$/, '').replace(/_/g, ' ')).trim();

  let pages = Number(info.numPages) || 1;
  let searchPages = [];
  let chapters = [];
  let usedOcr = false;
  let parsedLocally = false;
  let pdfIndexed = false;

  let savedWithoutServerIndex = false;
  if (info.format === 'pdf') {
    const notify = (payload) => {
      if (typeof onProgress === 'function') onProgress(payload);
      if (typeof onStatus === 'function' && payload?.stage) onStatus(payload.stage);
    };

    // 1. Локальный разбор текстовых PDF прямо через PDF.js (мгновенно и без сети)
    const localResult = await parsePdfLocally(file, notify);
    if (localResult && !localResult.needsOcr) {
      pages = localResult.pages;
      searchPages = localResult.search_pages;
      chapters = localResult.chapters;
      usedOcr = false;
      parsedLocally = true;
      pdfIndexed = true;
    } else {
      // 2. Если PDF — скан (или локальный разбор не удался), пробуем серверный OCR
      notify({
        phase: 'upload',
        percent: 2,
        stage: localResult?.needsOcr ? 'Скан без текстового слоя — отправка на OCR…' : 'Отправка на серверную обработку…',
      });
      const processed = await processPdfOnServer(file, cleanTitle, onStatus, onProgress);
      if (processed) {
        pages = processed.pages;
        searchPages = processed.search_pages;
        chapters = processed.chapters;
        usedOcr = processed.usedOcr;
        parsedLocally = false;
        pdfIndexed = true;
      } else {
        savedWithoutServerIndex = true;
        if (localResult?.pages) pages = localResult.pages;
        if (Array.isArray(localResult?.partialSearchPages)) searchPages = localResult.partialSearchPages;
        if (Array.isArray(localResult?.partialChapters)) chapters = localResult.partialChapters;
      }
    }
  }

  const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    id,
    title: cleanTitle,
    category: (category || 'Клинический протокол').trim(),
    section: section || 'my-materials', // 'my-materials' | 'books' | 'emergency' | 'cr-rf'
    format: info.format,
    size: file.size,
    pages,
    blob: file,
    thumbnail: info.thumbnail,
    snippet: info.snippet || '',
    search_pages: searchPages,
    chapters,
    usedOcr,
    parsedLocally,
    pdfIndexed,
    addedAt: Date.now(),
  };

  onProgress?.({
    phase: savedWithoutServerIndex ? 'fallback' : 'saving',
    percent: 99,
    stage: savedWithoutServerIndex
      ? 'Сохранение оригинала без распознавания…'
      : (parsedLocally ? 'Сохранение локального индекса…' : 'Сохранение на устройстве…'),
  });
  await saveCustomMaterial(record);
  return record;
}

function getSectionMeta(sectionId) {
  if (sectionId === 'emergency') {
    return { book_id: 'emergency', book_title: 'Неотложные протоколы', book_short: 'Неотложные' };
  }
  if (sectionId === 'books') {
    return { book_id: 'custom-books', book_title: 'Учебники', book_short: 'Учебники' };
  }
  if (sectionId === 'cr-rf') {
    return { book_id: 'cr-rf', book_title: 'Клинические рекомендации РФ', book_short: 'Клинрекомендации' };
  }
  return { book_id: 'my-materials', book_title: 'Мои материалы', book_short: 'Мои материалы' };
}

// Преобразование записи из IndexedDB в элемент(ы) каталога статей для приложения
export function customMaterialToCatalogItems(record) {
  const meta = getSectionMeta(record.section || 'my-materials');
  const fmt = record.format || 'pdf';
  const totalPages = Number(record.pages) || Number(record.pdf?.pages) || 1;
  const allSearchPages = Array.isArray(record.search_pages) ? record.search_pages : [];
  const chapters = Array.isArray(record.chapters) ? record.chapters : [];

  if (fmt === 'pdf' && !record.keepWholePdf && chapters.length >= 2) {
    return chapters.map((ch, idx) => {
      const start = Math.max(1, Number(ch.start) || 1);
      const end = Math.max(start, Math.min(totalPages, Number(ch.end) || totalPages));
      const slicePages = end - start + 1;
      const chapterSearchPages = allSearchPages.filter((p) => p.page >= start && p.page <= end);
      return {
        id: `${record.id}_ch_${idx}`,
        title: ch.title || `${record.title} (ч. ${idx + 1})`,
        category: record.category || meta.book_short,
        format: fmt,
        type: 'pdf',
        targetSection: record.section || 'my-materials',
        pages: slicePages,
        source: {
          book_id: record.id,
          book_title: record.title,
          book_short: record.title,
          book_tile_title: record.title,
          book_cover: record.thumbnail || null,
          pages: totalPages,
          year: new Date(record.addedAt || Date.now()).getFullYear(),
        },
        customThumbnail: record.thumbnail || null,
        fileSize: record.size || 0,
        addedAt: record.addedAt || Date.now(),
        codeVersion: record.codeVersion || null,
        isCustom: true,
        customId: record.id,
        search_pages: chapterSearchPages,
        pdf: {
          isCustom: true,
          isSlice: true,
          customId: record.id,
          pages: slicePages,
          start,
          end,
        },
      };
    });
  }

  return [customMaterialToCatalogItem(record)];
}

export function customMaterialToCatalogItem(record) {
  const meta = getSectionMeta(record.section || 'my-materials');
  const fmt = record.format || 'pdf';

  const pages = Number(record.pages) || Number(record.pdf?.pages) || 1;

  const item = {
    id: record.id,
    title: record.title,
    category: record.category || meta.book_short,
    format: fmt,
    type: fmt === 'pdf' ? 'pdf' : (fmt === 'fb2' ? 'fb2' : 'markdown'),
    targetSection: record.section || 'my-materials',
    pages: pages,
    source: {
      book_id: meta.book_id,
      book_title: meta.book_title,
      book_short: meta.book_short,
      book_tile_title: record.title,
      book_cover: record.thumbnail || null,
      pages: pages,
      year: new Date(record.addedAt || Date.now()).getFullYear(),
    },
    customThumbnail: record.thumbnail || null,
    fileSize: record.size || 0,
    addedAt: record.addedAt || Date.now(),
    codeVersion: record.codeVersion || null,
    isCustom: true,
    customId: record.id,
    search_pages: Array.isArray(record.search_pages) ? record.search_pages : [],
  };

  if (fmt === 'pdf') {
    item.needsPdfIndex = !record.pdfIndexed && !item.search_pages.some((page) => page?.text?.trim());
    item.pdf = {
      isCustom: true,
      customId: record.id,
      chapters: Array.isArray(record.chapters) ? record.chapters : [],
      pages: pages,
      start: 1,
      end: pages,
    };
  } else if (fmt === 'fb2') {
    item.fb2 = {
      isCustom: true,
      customId: record.id,
      file: '',
    };
  } else {
    item.snippet = record.snippet || '';
    item.content_markdown = ''; // Загружается целиком из blob при открытии в ридере
  }

  return item;
}

// Загрузка всех пользовательских материалов в виде элементов каталога
export async function loadCustomCatalogItems() {
  const records = await getAllCustomMaterials();

  // Самоисцеление метаданных: если у ранее сохраненного PDF было ошибочно записано 1 стр. при реальном размере > 1 МБ,
  // в фоне перепроверяем реальное число страниц и обновляем запись в IndexedDB
  records.forEach((rec) => {
    if (rec.format === 'pdf' && (Number(rec.pages) <= 1) && rec.blob && (rec.size > 500000)) {
      inspectCustomFile(rec.blob).then((info) => {
        if (info.numPages && info.numPages > 1 && info.numPages !== rec.pages) {
          updateCustomMaterial(rec.id, {
            pages: info.numPages,
            ...(!rec.thumbnail && info.thumbnail ? { thumbnail: info.thumbnail } : {}),
          }).catch(() => {});
        }
      }).catch(() => {});
    }
  });

  return records.flatMap(customMaterialToCatalogItems);
}

export { getCustomMaterial, deleteCustomMaterial, getAllCustomMaterials, getPdfJs };
