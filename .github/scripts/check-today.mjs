#!/usr/bin/env node
/**
 * Chequeo matutino del Heraldo de Goma.
 * Lee data.json (el mismo archivo que usa el panel), revisa el día de hoy en
 * hora de Uruguay y manda un correo con lo que falta. Los nombres de las
 * secciones, las fechas de inicio y la numeración salen de data.json.
 */
import { readFileSync } from 'node:fs';

const DATA_PATH = process.env.DATA_PATH || 'data.json';
const DEFAULT_SECTIONS = {
  1: { label: 'Editorial', short: 'Matilde' },
  2: { label: 'Noticias del Mundo', short: 'Noticias' },
  3: { label: 'Ludoteca', short: 'Ludo' },
  4: { label: 'Noticias del Mundo', short: 'Noticias' },
  5: { label: 'Editorial', short: 'Martín' },
  6: { label: 'El Rancho de Angela', short: 'Rancho' },
  0: { label: 'Fonoteca', short: 'Fonoteca' },
};
const DEFAULT_STARTS = { heraldo: '2021-09-21', galeria: '2022-01-17' };
const SECS = ['efemerides', 'diade', 'secundaria', 'tira', 'galeria'];
const DIADE_SINCE = '2027-01-01'; // la sección Día de… existe desde esta fecha
const secsFor = (iso) => (iso < DIADE_SINCE ? SECS.filter((s) => s !== 'diade') : SECS);
const COMICS = { mafalda: 'Mafalda', gaturro: 'Gaturro', garfield: 'Garfield', charlie: 'Charlie Brown', pingu: 'Pingu' };
const NAMES = { heraldo: 'el Heraldo', galeria: 'la Galería' };
const WEEKDAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const pad = (n) => String(n).padStart(2, '0');
const isoOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const parts = (iso) => { const [y, m, d] = iso.split('-').map(Number); return { y, m, d }; };
const utc = (iso) => { const p = parts(iso); return Date.UTC(p.y, p.m - 1, p.d); };
const weekday = (iso) => new Date(utc(iso)).getUTCDay();
const addDays = (iso, n) => { const t = new Date(utc(iso) + n * 86400000); return isoOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); };
const diffDays = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Uruguay está fijo en UTC-3 todo el año.
function todayMontevideo() {
  const t = new Date(Date.now() - 3 * 3600000);
  return isoOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

// Devuelve los datos en el formato del panel actual aunque el archivo sea viejo.
function normalize(raw) {
  if (!raw || typeof raw !== 'object') return { days: {}, periods: [], settings: {}, numbering: null };
  if (raw.version === 2) return raw;
  const days = {};
  for (const [iso, o] of Object.entries(raw.days || {})) {
    if (!o) continue;
    const sec = Object.values(o.secundaria || {})[0];
    days[iso] = {
      efemerides: { status: o.efemerides?.status },
      secundaria: { status: sec?.status },
      tira: { status: o.tira?.status, comic: o.tira?.comic },
      galeria: { status: o.galeria?.status, birth: o.galeria?.flagBirth, death: o.galeria?.flagDeath, name: o.galeria?.flagName },
    };
  }
  return { days, periods: raw.editionPeriods || [], settings: {}, numbering: raw.numbering || null };
}

function loadData() {
  try {
    return normalize(JSON.parse(readFileSync(DATA_PATH, 'utf8')));
  } catch (e) {
    console.error(`No se pudo leer ${DATA_PATH}: ${e.message}`);
    return normalize(null);
  }
}

const statusOf = (data, iso, sec) => data.days?.[iso]?.[sec]?.status || 'pendiente';
const findPeriod = (data, iso) => (data.periods || []).find((p) => diffDays(p.startDate, iso) >= 0 && diffDays(iso, p.endDate) >= 0) || null;
const startsOf = (data) => ({ ...DEFAULT_STARTS, ...(data.settings?.starts || {}) });
const issue = (data, pub, iso) => 1 + diffDays(startsOf(data)[pub], iso);
const fullyReady = (data, iso) => secsFor(iso).every((s) => statusOf(data, iso, s) === 'listo');
function sectionName(data, wd) {
  const s = { ...DEFAULT_SECTIONS, ...(data.settings?.sections || {}) }[wd] || DEFAULT_SECTIONS[wd];
  return s.short && !s.label.toLowerCase().includes(s.short.toLowerCase().slice(0, 4)) ? `${s.label} (${s.short})` : s.label;
}

function milestones(data, iso) {
  const out = [];
  const p = parts(iso);
  for (const [pub, st] of Object.entries(startsOf(data))) {
    const s = parts(st);
    if (s.m === p.m && s.d === p.d && p.y > s.y) out.push(`Hoy ${NAMES[pub]} cumple ${p.y - s.y} años.`);
    const n = issue(data, pub, iso);
    if (n > 0 && n % 100 === 0) out.push(`Hoy sale ${NAMES[pub]} N°${n}.`);
  }
  return out;
}

async function sendEmail(subject, html) {
  const apiKey = process.env.RESEND_API_KEY;
  const to = process.env.NOTIFY_EMAIL;
  if (!apiKey || !to) throw new Error('Faltan las variables RESEND_API_KEY o NOTIFY_EMAIL');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'El Heraldo de Goma <onboarding@resend.dev>', to: [to], subject, html }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Resend respondió ${res.status}: ${text.slice(0, 300)}`);
  }
  console.log('Correo enviado a ' + to);
}

export function buildEmail(data, iso) {
  const wd = weekday(iso);
  const day = data.days?.[iso] || {};
  const comic = COMICS[day.tira?.comic];
  const checklist = [
    { label: 'Efemérides', status: statusOf(data, iso, 'efemerides') },
    { label: sectionName(data, wd), status: statusOf(data, iso, 'secundaria') },
    { label: comic ? `Tira cómica (${comic})` : 'Tira cómica', status: statusOf(data, iso, 'tira') },
    { label: 'Galería de Goma', status: statusOf(data, iso, 'galeria') },
  ];
  if (iso >= DIADE_SINCE) checklist.splice(1, 0, { label: 'Día de…', status: statusOf(data, iso, 'diade') });
  const missing = checklist.filter((i) => i.status !== 'listo');

  const p = parts(iso);
  const dateLabel = `${WEEKDAYS[wd]} ${p.d} de ${MONTHS[p.m - 1]}`;
  const hN = issue(data, 'heraldo', iso);
  const gN = issue(data, 'galeria', iso);
  const period = findPeriod(data, iso);
  const edition = period ? (period.type === 'tematica' ? 'temática' : 'estándar') : 'sin tramo asignado';
  const marks = milestones(data, iso);

  let consecutive = 0;
  for (let i = 0; i < 150 && fullyReady(data, addDays(iso, i)); i++) consecutive++;
  let gapFrom = null;
  for (let i = 0; i < 14; i++) if (!findPeriod(data, addDays(iso, i))) { gapFrom = addDays(iso, i); break; }

  const head = hN != null ? `Heraldo N°${hN}` : 'Heraldo';
  const party = marks.length ? '🎉 ' : '';
  const subject = missing.length
    ? `${party}⚠️ ${head}: falta${missing.length === 1 ? '' : 'n'} ${missing.length} para hoy`
    : `${party}✅ ${head}: hoy está listo`;

  let html = `<p><strong>${esc(dateLabel)}</strong>`;
  if (hN != null) html += ` · Heraldo N°${hN}`;
  if (gN != null) html += ` · Galería N°${gN} (${edition})`;
  html += '</p>';
  if (marks.length) html += `<p><strong>${marks.map(esc).join(' ')}</strong></p>`;
  html += missing.length
    ? '<p>Todavía falta:</p><ul>' + missing.map((i) => `<li>${esc(i.label)}: ${i.status === 'progreso' ? 'en curso' : 'pendiente'}</li>`).join('') + '</ul>'
    : '<p>Todo listo para hoy.</p>';
  if (day.galeria?.birth || day.galeria?.death) {
    const kind = [day.galeria.birth ? 'nacimiento' : '', day.galeria.death ? 'defunción' : ''].filter(Boolean).join(' y ');
    html += `<p>Galería con efeméride de artista: ${kind}${day.galeria.name ? ` de ${esc(day.galeria.name)}` : ''}.</p>`;
  }
  html += `<p>Días consecutivos completos desde hoy: ${consecutive}.</p>`;
  if (gapFrom) {
    const g = parts(gapFrom);
    html += `<p>⚠️ La Galería no tiene tramo asignado desde el ${WEEKDAYS[weekday(gapFrom)].toLowerCase()} ${g.d}/${g.m}.</p>`;
  }
  if (process.env.PAGES_URL) html += `<p><a href="${esc(process.env.PAGES_URL)}">Abrir el panel</a></p>`;
  return { subject, html };
}

async function main() {
  const { subject, html } = buildEmail(loadData(), process.env.DATE || todayMontevideo());
  if (process.env.DRY_RUN) { console.log(subject + '\n' + html); return; }
  await sendEmail(subject, html);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error('Error: ' + e.message); process.exit(1); });
}
