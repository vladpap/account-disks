/*
 * PROTOTYPE ONLY — throwaway interactions for the Telegram mini-app study.
 *
 * Plan: three variants of the Telegram mini-app (A — как в макете, B — по проектам,
 * C — пульт действий), switchable via ?variant=A|B|C on this single throwaway page.
 *
 * Реальный продукт собирать с использованием Astryx (astryx-web-ui), а не переносить этот прототип в продакшн.
 *
 * Everything is in memory: mock data lives in `disks` and resets on reload.
 */

const app = document.getElementById('app');
const switcher = document.getElementById('switcher');

/* ------------------------------------------------------------------ */
/* Mock data                                                           */
/* ------------------------------------------------------------------ */

const TOTALS_SEED = { inWork: 112, projects: 38 };
const stats = { ...TOTALS_SEED };

const TODAY = (() => {
  const now = new Date();
  const day = String(now.getDate()).padStart(2, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${day}.${month}.${now.getFullYear()}`;
})();

const projects = [
  { id: 'cheburashka', name: 'Чебурашка 3', tone: '#e8f0fe', ink: '#1a73e8', initials: 'Ч3' },
  { id: 'master', name: 'Мастер и Маргарита', tone: '#fef3e2', ink: '#b45309', initials: 'ММ' },
  { id: 'romashka', name: 'Реклама «Ромашка»', tone: '#e7f6ec', ink: '#1b7f3b', initials: 'РР' },
  { id: 'sever', name: 'Документальный: Север', tone: '#ece9fe', ink: '#5b47c9', initials: 'ДС' },
  { id: 'avgust', name: 'Клип «Август»', tone: '#fde8ef', ink: '#be185d', initials: 'КА' },
];

const disks = [
  { id: 'd-a23', name: 'A23', projectId: 'cheburashka', receivedAt: '12.07.2026', acceptedBy: 'Vladimir Papin', photo: 'box', note: '', status: 'work' },
  { id: 'd-a34', name: 'A34', projectId: 'cheburashka', receivedAt: '12.07.2026', acceptedBy: 'Vladimir Papin', photo: 'box', note: 'Диск отдать курьеру Яндекса, взять телефон и позвонить по номеру +7(966)-095-55-37', status: 'work' },
  { id: 'd-17', name: '17 шт.', projectId: 'cheburashka', receivedAt: '12.07.2026', acceptedBy: 'Vladimir Papin', photo: 'collection', note: 'Коробка с исходниками, 17 дисков', status: 'work' },
  { id: 'd-a24', name: 'A23', projectId: 'cheburashka', receivedAt: '12.07.2026', acceptedBy: 'Vladimir Papin', photo: 'red', note: '', status: 'work' },
  { id: 'd-a25', name: 'A23', projectId: 'cheburashka', receivedAt: '12.07.2026', acceptedBy: 'Vladimir Papin', photo: 'yellow', note: '', status: 'work' },
  { id: 'd-lto4', name: 'LTO-04', projectId: 'master', receivedAt: '03.07.2026', acceptedBy: 'Anna Sokolova', photo: 'stack', note: '', status: 'work' },
  { id: 'd-lto5', name: 'LTO-05', projectId: 'master', receivedAt: '03.07.2026', acceptedBy: 'Anna Sokolova', photo: 'stack', note: '', status: 'work' },
  { id: 'd-dvd12', name: 'DVD-12', projectId: 'master', receivedAt: '05.07.2026', acceptedBy: 'Anna Sokolova', photo: 'red', note: '', status: 'work' },
  { id: 'd-cf1', name: 'CF-01', projectId: 'romashka', receivedAt: '10.07.2026', acceptedBy: 'Vladimir Papin', photo: 'canvas', note: '', status: 'work' },
  { id: 'd-hdcam1', name: 'HDCAM-1', projectId: 'sever', receivedAt: '01.07.2026', acceptedBy: 'Anna Sokolova', photo: 'yellow', note: '', status: 'work' },
  { id: 'd-a17', name: 'A17', projectId: 'cheburashka', receivedAt: '20.06.2026', acceptedBy: 'Vladimir Papin', photo: 'yellow', note: '', status: 'archive', returnedAt: '28.06.2026', returnNote: 'Отдан заказчику полностью' },
  { id: 'd-lto2', name: 'LTO-02', projectId: 'master', receivedAt: '15.06.2026', acceptedBy: 'Anna Sokolova', photo: 'stack', note: '', status: 'archive', returnedAt: '21.06.2026', returnNote: '' },
  { id: 'd-dvd1', name: 'DVD-01', projectId: 'romashka', receivedAt: '02.06.2026', acceptedBy: 'Vladimir Papin', photo: 'red', note: '', status: 'archive', returnedAt: '18.06.2026', returnNote: '' },
  { id: 'd-cf0', name: 'CF-00', projectId: 'avgust', receivedAt: '22.05.2026', acceptedBy: 'Anna Sokolova', photo: 'canvas', note: '', status: 'archive', returnedAt: '30.05.2026', returnNote: '' },
];

const events = [
  { id: 'e1', type: 'in', diskName: 'A34', projectName: 'Чебурашка 3', time: 'сегодня, 09:12', photo: 'box' },
  { id: 'e2', type: 'out', diskName: 'A17', projectName: 'Чебурашка 3', time: 'вчера, 18:40', photo: 'yellow' },
  { id: 'e3', type: 'in', diskName: 'LTO-04', projectName: 'Мастер и Маргарита', time: 'вчера, 15:05', photo: 'stack' },
];

const PHOTO_CYCLE = ['box', 'collection', 'red', 'yellow', 'stack', 'canvas'];

/* ------------------------------------------------------------------ */
/* Icons                                                               */
/* ------------------------------------------------------------------ */

const stroke = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';

const icons = {
  eject: '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M12 4.6 4.2 16.2h15.6L12 4.6Z"/><rect x="4.2" y="18.4" width="15.6" height="2.4" rx="1.2"/></svg>',
  ejectSm: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12 4.6 4.2 16.2h15.6L12 4.6Z"/><rect x="4.2" y="18.4" width="15.6" height="2.4" rx="1.2"/></svg>',
  camera: '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M9.2 5.5 8.3 7H5.5A2.5 2.5 0 0 0 3 9.5v8A2.5 2.5 0 0 0 5.5 20h13a2.5 2.5 0 0 0 2.5-2.5v-8A2.5 2.5 0 0 0 18.5 7h-2.8l-.9-1.5a1.8 1.8 0 0 0-1.55-.8h-2.5c-.64 0-1.22.3-1.55.8ZM12 9a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z"/></svg>',
  cameraPlus: '<svg viewBox="0 0 24 24" width="24" height="24" ' + stroke + ' aria-hidden="true"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.2l1-1.6A1.6 1.6 0 0 1 10.1 3.7h3.8a1.6 1.6 0 0 1 1.4.7l1 1.6h1.2A2.5 2.5 0 0 1 20 8.5v9A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5v-9Z"/><circle cx="12" cy="13" r="3.5"/><path d="M12 11.6v2.8M10.6 13h2.8"/></svg>',
  megaphone: '<svg viewBox="0 0 24 24" width="27" height="27" fill="currentColor" aria-hidden="true"><path d="M3 10v4a1 1 0 0 0 1 1h2l3.2 4.3c.4.5 1.3.2 1.3-.5V5.2c0-.7-.9-1-1.3-.5L6 9H4a1 1 0 0 0-1 1Zm14.5-3.2a1 1 0 0 0-1.4 1.4 5.6 5.6 0 0 1 0 7.6 1 1 0 0 0 1.4 1.4 7.6 7.6 0 0 0 0-10.4Zm-2.6 2.6a1 1 0 0 0-1.4 1.4 2 2 0 0 1 0 2.4 1 1 0 0 0 1.4 1.4 4 4 0 0 0 0-5.2Z"/></svg>',
  search: '<svg viewBox="0 0 24 24" width="19" height="19" ' + stroke + ' aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.2 4.2"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="20" height="20" ' + stroke + ' stroke-width="2.4" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  arrowLeft: '<svg viewBox="0 0 24 24" width="20" height="20" ' + stroke + ' aria-hidden="true"><path d="M19 12H5m6-6-6 6 6 6"/></svg>',
  chevronRight: '<svg viewBox="0 0 24 24" width="18" height="18" ' + stroke + ' aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>',
  arrowDown: '<svg viewBox="0 0 24 24" width="18" height="18" ' + stroke + ' stroke-width="2.1" aria-hidden="true"><path d="M12 4v15m0 0-5.5-5.5M12 19l5.5-5.5"/></svg>',
  work: '<svg viewBox="0 0 24 24" width="24" height="24" ' + stroke + ' aria-hidden="true"><path d="M4.5 12a7.5 7.5 0 0 1 12.8-5.3M19.5 12a7.5 7.5 0 0 1-12.8 5.3"/><path d="M17.5 3.2v3.6h-3.6M6.5 20.8v-3.6h3.6"/></svg>',
  archive: '<svg viewBox="0 0 24 24" width="24" height="24" ' + stroke + ' aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M12 8v7m0 0-2.7-2.7M12 15l2.7-2.7"/><path d="M8.5 18.5h7"/></svg>',
  settings: '<svg viewBox="0 0 24 24" width="24" height="24" ' + stroke + ' aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="3"/><circle cx="12" cy="12" r="3"/><path d="M12 6.2v1.6M12 16.2v1.6M6.2 12h1.6M16.2 12h1.6M7.9 7.9l1.1 1.1M15 15l1.1 1.1M16.1 7.9 15 9M9 15l-1.1 1.1"/></svg>',
  help: '<svg viewBox="0 0 24 24" width="24" height="24" ' + stroke + ' aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.7 2.2c-.9.5-1.3 1-1.3 1.9"/><circle cx="12" cy="16.6" r=".9" fill="currentColor" stroke="none"/></svg>',
  pulse: '<svg viewBox="0 0 24 24" width="24" height="24" ' + stroke + ' aria-hidden="true"><path d="M3.5 12h4l2-5.5 4.5 11 2-5.5h4.5"/></svg>',
  list: '<svg viewBox="0 0 24 24" width="24" height="24" ' + stroke + ' aria-hidden="true"><rect x="4" y="4.5" width="16" height="15" rx="2.5"/><path d="M8 9h8M8 12.5h8M8 16h5"/></svg>',
};

/* ------------------------------------------------------------------ */
/* Photo thumbnails (inline SVG stand-ins for real photos)             */
/* ------------------------------------------------------------------ */

const PHOTO_ART = {
  box: '<svg viewBox="0 0 64 72" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="64" height="72" fill="#5a3b28"/><rect y="48" width="64" height="24" fill="#6b4630"/><rect x="14" y="17" width="36" height="37" rx="3" fill="#151515"/><rect x="18" y="21" width="28" height="7" rx="1" fill="#e53935"/><text x="20" y="26.5" font-size="4.6" font-weight="700" fill="#fff" font-family="Arial">ONE TOUCH</text><rect x="18" y="33" width="12" height="14" rx="1.5" fill="#cfd8dc"/><circle cx="24" cy="40" r="5" fill="#90a4ae"/><rect x="33" y="34" width="12" height="2.4" rx="1" fill="#9e9e9e"/><rect x="33" y="39" width="9" height="2.4" rx="1" fill="#757575"/><rect x="18" y="46" width="28" height="3" rx="1" fill="#333"/></svg>',
  collection: '<svg viewBox="0 0 64 72" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="64" height="72" fill="#6d4c33"/><rect y="0" width="64" height="18" fill="#8d6e63"/><rect x="4" y="20" width="56" height="15" rx="1.5" fill="#3e2723"/><rect x="7" y="22" width="6" height="11" fill="#ef5350"/><rect x="14" y="22" width="5" height="11" fill="#42a5f5"/><rect x="20" y="22" width="7" height="11" fill="#ffca28"/><rect x="28" y="22" width="5" height="11" fill="#66bb6a"/><rect x="34" y="22" width="6" height="11" fill="#ab47bc"/><rect x="41" y="22" width="6" height="11" fill="#26c6da"/><rect x="48" y="22" width="7" height="11" fill="#ff7043"/><rect x="4" y="37" width="56" height="15" rx="1.5" fill="#4e342e"/><rect x="7" y="39" width="7" height="11" fill="#8d6e63"/><rect x="15" y="39" width="6" height="11" fill="#ffd54f"/><rect x="22" y="39" width="5" height="11" fill="#e53935"/><rect x="28" y="39" width="7" height="11" fill="#5c6bc0"/><rect x="36" y="39" width="6" height="11" fill="#26a69a"/><rect x="43" y="39" width="5" height="11" fill="#ec407a"/><rect x="49" y="39" width="6" height="11" fill="#ffa726"/><rect x="4" y="54" width="56" height="15" rx="1.5" fill="#3e2723"/><rect x="7" y="56" width="5" height="11" fill="#42a5f5"/><rect x="13" y="56" width="7" height="11" fill="#ffca28"/><rect x="21" y="56" width="6" height="11" fill="#66bb6a"/><rect x="28" y="56" width="5" height="11" fill="#ef5350"/><rect x="34" y="56" width="7" height="11" fill="#ab47bc"/><rect x="42" y="56" width="6" height="11" fill="#26c6da"/><rect x="49" y="56" width="6" height="11" fill="#ff7043"/></svg>',
  red: '<svg viewBox="0 0 64 72" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="64" height="72" fill="#3e2723"/><rect y="50" width="64" height="22" fill="#4e342e"/><rect x="12" y="14" width="40" height="44" rx="3" fill="#c62828"/><rect x="16" y="18" width="32" height="12" rx="1.5" fill="#212121"/><text x="19" y="26" font-size="6" font-weight="700" fill="#fff" font-family="Arial">FILM</text><rect x="16" y="34" width="32" height="16" rx="1.5" fill="#ef9a9a"/><circle cx="32" cy="42" r="4.5" fill="#b71c1c"/></svg>',
  yellow: '<svg viewBox="0 0 64 72" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="64" height="72" fill="#4e342e"/><rect x="10" y="18" width="44" height="40" rx="3" fill="#fdd835"/><rect x="14" y="23" width="36" height="16" rx="1.5" fill="#212121"/><text x="17" y="34" font-size="7" font-weight="700" fill="#fdd835" font-family="Arial">DVD-R</text><rect x="14" y="43" width="22" height="3" rx="1" fill="#b28704"/><rect x="14" y="48" width="16" height="2.5" rx="1" fill="#c79a00"/></svg>',
  stack: '<svg viewBox="0 0 64 72" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="64" height="72" fill="#37474f"/><rect x="8" y="40" width="48" height="12" rx="2" fill="#263238"/><rect x="12" y="32" width="40" height="10" rx="2" fill="#455a64"/><rect x="16" y="24" width="32" height="9" rx="2" fill="#607d8b"/><rect x="20" y="26" width="24" height="2.5" rx="1" fill="#cfd8dc"/><rect x="16" y="34" width="28" height="2.5" rx="1" fill="#b0bec5"/><rect x="12" y="42" width="36" height="2.5" rx="1" fill="#90a4ae"/><rect x="22" y="54" width="20" height="4" rx="2" fill="#1de9b6" opacity=".7"/></svg>',
  canvas: '<svg viewBox="0 0 64 72" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="64" height="72" fill="#0f766e"/><rect width="64" height="30" fill="#14b8a6" opacity=".55"/><rect x="12" y="16" width="40" height="42" rx="3" fill="#111827"/><rect x="16" y="20" width="32" height="10" rx="1.5" fill="#2dd4bf"/><text x="19" y="28" font-size="6" font-weight="700" fill="#042f2e" font-family="Arial">HDCAM</text><rect x="16" y="34" width="20" height="3" rx="1" fill="#9ca3af"/><rect x="16" y="40" width="27" height="2.5" rx="1" fill="#6b7280"/><circle cx="42" cy="48" r="5" fill="#0d9488"/></svg>',
};

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function photoThumb(kind, extraClass = '') {
  return `<span class="thumb ${extraClass}">${PHOTO_ART[kind] || PHOTO_ART.box}</span>`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function getProject(id) {
  return projects.find((project) => project.id === id) || { id, name: 'Без проекта', tone: '#eef1f5', ink: '#475569', initials: '—' };
}

function getDisk(id) {
  return disks.find((disk) => disk.id === id);
}

function plural(count, one, few, many) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function logo(extraClass = '') {
  return `<div class="logo ${extraClass}" aria-label="NIKA digital">
    <span class="logo-nika">NIKA</span>
    <span class="logo-digital"><i style="color:#e53935">d</i><i style="color:#2e9e4f">i</i><i style="color:#f9a825">g</i><i style="color:#1e88e5">i</i><i style="color:#d81b60">t</i><i style="color:#43a047">a</i><i style="color:#f57c00">l</i></span>
  </div>`;
}

function toastHtml() {
  if (!state.toast) return '';
  return `<div class="toast" role="status">
    <span class="toast__icon">${icons.megaphone}</span>
    <div class="toast__body"><strong>${escapeHtml(state.toast.title)}</strong><span>${escapeHtml(state.toast.text)}</span></div>
  </div>`;
}

function projectOptions(selectedId) {
  return projects.map((project) => `<option value="${project.id}" ${project.id === selectedId ? 'selected' : ''}>${escapeHtml(project.name)}</option>`).join('');
}

function setPath(target, path, value) {
  const keys = path.split('.');
  let cursor = target;
  for (let index = 0; index < keys.length - 1; index += 1) {
    cursor = cursor[keys[index]];
    if (!cursor) return;
  }
  cursor[keys[keys.length - 1]] = value;
}

/* ------------------------------------------------------------------ */
/* State & mutators                                                    */
/* ------------------------------------------------------------------ */

const state = {
  variant: 'A',
  toast: null,
  A: { screen: 'work', selectedDiskId: 'd-a34', receiveProject: 'cheburashka', receiveName: '', receiveNote: '', receivePhoto: null, returnNote: '', formError: null },
  B: { tab: 'work', query: '', projectId: null, sheet: null, receiveProject: 'cheburashka', receiveName: '', receiveNote: '', receivePhoto: null, returnNote: '', formError: null },
  C: { screen: 'home', query: '', registryQuery: '', registryFilter: 'all', pickQuery: '', pickedId: null, receiveProject: 'cheburashka', receiveName: '', receiveNote: '', receivePhoto: null, returnNote: '', formError: null },
};

const variants = {
  A: { key: 'A', name: 'Как в макете', render: renderA },
  B: { key: 'B', name: 'По проектам', render: renderB },
  C: { key: 'C', name: 'Пульт действий', render: renderC },
};
const variantOrder = ['A', 'B', 'C'];

function resetReceive(bucket) {
  bucket.receiveProject = projects[0].id;
  bucket.receiveName = '';
  bucket.receiveNote = '';
  bucket.receivePhoto = null;
  bucket.formError = null;
}

function cyclePhoto(bucket) {
  if (!bucket.receivePhoto) {
    bucket.receivePhoto = PHOTO_CYCLE[0];
    return;
  }
  const nextIndex = (PHOTO_CYCLE.indexOf(bucket.receivePhoto) + 1) % PHOTO_CYCLE.length;
  bucket.receivePhoto = PHOTO_CYCLE[nextIndex];
}

function addEvent(type, disk) {
  events.unshift({
    id: `e-${Date.now()}`,
    type,
    diskName: disk.name,
    projectName: getProject(disk.projectId).name,
    time: 'только что',
    photo: disk.photo,
  });
}

function addDisk({ name, projectId, note, photo }) {
  const disk = {
    id: `d-${Date.now()}`,
    name: name.trim(),
    projectId,
    receivedAt: TODAY,
    acceptedBy: 'Vladimir Papin',
    photo: photo || 'box',
    note: (note || '').trim(),
    status: 'work',
  };
  disks.unshift(disk);
  stats.inWork += 1;
  addEvent('in', disk);
  return disk;
}

function returnDisk(disk, note) {
  disk.status = 'archive';
  disk.returnedAt = TODAY;
  disk.returnNote = (note || '').trim();
  stats.inWork = Math.max(0, stats.inWork - 1);
  addEvent('out', disk);
}

let toastTimer = null;

function showToast(title, text) {
  state.toast = { title, text };
  clearTimeout(toastTimer);
  render();
  toastTimer = setTimeout(() => {
    state.toast = null;
    render();
  }, 3400);
}

function submitReceive(bucketKey) {
  const bucket = state[bucketKey];
  const name = bucket.receiveName.trim();
  if (!name) {
    bucket.formError = 'name';
    render({ focusId: `${bucketKey}-receive-name` });
    return;
  }
  const projectId = projects.some((project) => project.id === bucket.receiveProject) ? bucket.receiveProject : projects[0].id;
  const disk = addDisk({ name, projectId, note: bucket.receiveNote, photo: bucket.receivePhoto || 'box' });
  const project = getProject(projectId);
  resetReceive(bucket);
  if (bucketKey === 'A') state.A.screen = 'work';
  if (bucketKey === 'B') state.B.sheet = null;
  if (bucketKey === 'C') { state.C.screen = 'home'; state.C.query = ''; }
  showToast('В чат отправлено сообщение.', `Диск ${disk.name}, проект ${project.name} - принят`);
}

function submitReturn(bucketKey, diskId) {
  const disk = getDisk(diskId);
  if (!disk || disk.status !== 'work') {
    render();
    return;
  }
  const bucket = state[bucketKey];
  const project = getProject(disk.projectId);
  returnDisk(disk, bucket.returnNote);
  bucket.returnNote = '';
  if (bucketKey === 'A') state.A.screen = 'work';
  if (bucketKey === 'B') state.B.sheet = null;
  if (bucketKey === 'C') { state.C.screen = 'home'; state.C.pickedId = null; }
  showToast('В чат отправлено сообщение.', `Диск ${disk.name}, проект ${project.name} - отдан`);
}

/* ================================================================== */
/* VARIANT A — «Как в макете»                                          */
/* ================================================================== */

function aHeaderStats() {
  return `<header class="a-header">
    ${logo()}
    <div class="a-header__stats">
      <div>Дисков в работе: <b>${stats.inWork}</b></div>
      <div>Количество проектов: <b>${stats.projects}</b></div>
    </div>
  </header>`;
}

function aHeaderTitle(title) {
  return `<header class="a-header a-header--title">
    ${logo()}
    <h1>${escapeHtml(title)}</h1>
  </header>`;
}

function aCard(disk) {
  const project = getProject(disk.projectId);
  const action = disk.status === 'work'
    ? `data-action="A-nav-return" data-id="${disk.id}"`
    : `data-action="A-archive-eject" data-id="${disk.id}"`;
  return `<article class="a-card">
    ${photoThumb(disk.photo)}
    <div class="a-card__info">
      <div class="a-row"><span>Проект:</span><span class="a-value">${escapeHtml(project.name)}</span></div>
      <div class="a-row"><span>Дата приема:</span><span class="a-value">${escapeHtml(disk.receivedAt)}</span></div>
      <div class="a-row"><span>Принял:</span><span class="a-value">${escapeHtml(disk.acceptedBy)}</span></div>
      <div class="a-row"><span>Имя диска:</span><span class="a-value">${escapeHtml(disk.name)}</span></div>
    </div>
    <button type="button" class="a-eject" ${action} aria-label="Отдать диск ${escapeHtml(disk.name)}">${icons.eject}</button>
  </article>`;
}

function aWorkContent() {
  const list = disks.filter((disk) => disk.status === 'work');
  return `<div class="a-page">
    <button type="button" class="a-btn a-btn--green a-add" data-action="A-nav-receive">Добавить диск</button>
    <div class="a-cards">${list.map(aCard).join('')}</div>
  </div>`;
}

function aArchiveContent() {
  const list = disks.filter((disk) => disk.status === 'archive');
  return `<div class="a-page a-page--archive">
    <div class="a-cards">${list.map(aCard).join('')}</div>
  </div>`;
}

function aReceiveContent() {
  const a = state.A;
  const photo = a.receivePhoto;
  return `<div class="a-page">
    <div class="a-form-card">
      <div class="a-photo-row">
        <button type="button" class="a-photo-add ${photo ? 'has-photo' : ''}" data-action="A-toggle-photo" aria-label="Добавить или заменить фото">
          ${photo ? photoThumb(photo) : `${icons.camera}<span>Добавить фото</span>`}
        </button>
        <div class="a-form-meta">
          <div>Дата: <span class="a-value">${TODAY}</span></div>
          <div>Принял: <span class="a-value">Vladimir Papin</span></div>
        </div>
      </div>

      <label class="a-field a-field--select">
        <span>Проект</span>
        <select data-model="A.receiveProject">${projectOptions(a.receiveProject)}</select>
      </label>

      <label class="a-field ${a.formError === 'name' ? 'is-invalid' : ''}">
        <span>Имя диска</span>
        <input type="text" autocomplete="off" data-model="A.receiveName" data-focus="A-receive-name" placeholder="Название проекта, имя диска, дата" value="${escapeHtml(a.receiveName)}" />
      </label>

      <label class="a-field">
        <span>Примечание</span>
        <input type="text" autocomplete="off" data-model="A.receiveNote" placeholder="Название проекта, имя диска, дата" value="${escapeHtml(a.receiveNote)}" />
      </label>
    </div>

    <button type="button" class="a-btn a-btn--green" data-action="A-receive-submit">Принять</button>
    <button type="button" class="a-btn a-btn--blue" data-action="A-cancel">Отмена</button>
  </div>`;
}

function aReturnContent() {
  const a = state.A;
  const disk = getDisk(a.selectedDiskId) || disks.find((item) => item.status === 'work');
  if (!disk) return aArchiveContent();
  const project = getProject(disk.projectId);
  return `<div class="a-page">
    <div class="a-return-title">Отдаем диск: <b>${escapeHtml(disk.name)}</b></div>

    <div class="a-return-card">
      ${photoThumb(disk.photo)}
      <dl class="a-return-fields">
        <dt>Проект:</dt><dd>${escapeHtml(project.name)}</dd>
        <dt>Дата приема:</dt><dd>${escapeHtml(disk.receivedAt)}</dd>
        <dt>Принял:</dt><dd>${escapeHtml(disk.acceptedBy)}</dd>
        <dt>Имя диска:</dt><dd>${escapeHtml(disk.name)}</dd>
        ${disk.note ? `<dt>Примечание:</dt><dd>${escapeHtml(disk.note)}</dd>` : ''}
      </dl>
    </div>

    <div class="a-return-form">
      <label class="a-field">
        <span>Примечание</span>
        <input type="text" autocomplete="off" data-model="A.returnNote" placeholder="Название проекта, имя диска, дата" value="${escapeHtml(a.returnNote)}" />
      </label>
    </div>

    <button type="button" class="a-btn a-btn--orange" data-action="A-return-submit">Отдаем</button>
    <button type="button" class="a-btn a-btn--blue" data-action="A-cancel">Отмена</button>
  </div>`;
}

function aPlaceholderContent(screen) {
  if (screen === 'settings') {
    return `<div class="a-placeholder">
      <div class="a-placeholder__card">
        <h2>Vladimir Papin</h2>
        <div>Участник чата «Учет материалов Ника Диджитал»</div>
        <p class="a-placeholder__note">Экран не из макета — заглушка, чтобы вкладка не была пустой.</p>
      </div>
    </div>`;
  }
  return `<div class="a-placeholder">
    <div class="a-placeholder__card">
      <h2>Приём диска</h2>
      <div>Нажмите «Добавить диск» во вкладке «В работе», заполните карточку и нажмите «Принять».</div>
    </div>
    <div class="a-placeholder__card">
      <h2>Отдача диска</h2>
      <div>Нажмите красную стрелку на карточке диска, добавьте примечание и нажмите «Отдаем».</div>
    </div>
    <div class="a-placeholder__card">
      <p class="a-placeholder__note">Экран не из макета — заглушка, чтобы вкладка не была пустой.</p>
    </div>
  </div>`;
}

function aTabbar() {
  const tabs = [
    { key: 'work', label: 'В работе', icon: icons.work },
    { key: 'archive', label: 'Архив', icon: icons.archive },
    { key: 'settings', label: 'Настройки', icon: icons.settings },
    { key: 'help', label: 'Помощь', icon: icons.help },
  ];
  const active = ['work', 'receive', 'return'].includes(state.A.screen) ? 'work' : state.A.screen;
  return `<nav class="a-tabbar" aria-label="Разделы">${tabs.map((tab) => `
    <button type="button" class="a-tab ${active === tab.key ? 'is-active' : ''}" data-action="A-tab" data-tab="${tab.key}">
      <span class="a-tab__icon">${tab.icon}</span><span>${tab.label}</span>
    </button>`).join('')}</nav>`;
}

function renderA() {
  const a = state.A;
  let inner = '';
  if (a.screen === 'work' || a.screen === 'archive') {
    inner = `${aHeaderStats()}<div class="a-scroll">${a.screen === 'work' ? aWorkContent() : aArchiveContent()}</div>`;
  } else {
    const titles = { receive: 'Прием диска', return: 'Отдача диска', settings: 'Настройки', help: 'Помощь' };
    let body = '';
    if (a.screen === 'receive') body = aReceiveContent();
    else if (a.screen === 'return') body = aReturnContent();
    else body = aPlaceholderContent(a.screen);
    inner = `${aHeaderTitle(titles[a.screen] || '')}<div class="a-scroll">${body}</div>`;
  }
  return `<section class="v v-a" aria-label="Вариант A — как в макете">${inner}${toastHtml()}${aTabbar()}</section>`;
}

/* ================================================================== */
/* VARIANT B — «По проектам»                                           */
/* ================================================================== */

function bSearchHtml() {
  const b = state.B;
  return `<div class="b-search">
    ${icons.search}
    <input type="text" autocomplete="off" aria-label="Поиск по проекту или имени диска" data-input="b-search" data-focus="b-search" placeholder="Проект или имя диска" value="${escapeHtml(b.query)}" />
    ${b.query ? `<button type="button" class="b-search__clear" data-action="B-clear-search" aria-label="Очистить поиск">×</button>` : ''}
  </div>`;
}

function bSegHtml() {
  const archive = state.B.tab === 'archive';
  return `<div class="b-seg" role="tablist" aria-label="Статус носителей">
    <button type="button" role="tab" aria-selected="${!archive}" class="${!archive ? 'is-active' : ''}" data-action="B-tab" data-tab="work">В работе</button>
    <button type="button" role="tab" aria-selected="${archive}" class="${archive ? 'is-active' : ''}" data-action="B-tab" data-tab="archive">Архив</button>
  </div>`;
}

function bHomeContent() {
  const b = state.B;
  const isArchive = b.tab === 'archive';
  const query = b.query.trim().toLowerCase();
  const tabDisks = disks.filter((disk) => disk.status === (isArchive ? 'archive' : 'work'));

  const groups = projects.map((project) => {
    const projectDisks = tabDisks.filter((disk) => disk.projectId === project.id);
    if (!projectDisks.length) return null;
    const nameMatches = !query || project.name.toLowerCase().includes(query);
    const matches = nameMatches ? projectDisks : projectDisks.filter((disk) => disk.name.toLowerCase().includes(query));
    if (query && matches.length === 0) return null;
    return { project, projectDisks, matches };
  }).filter(Boolean);

  const cards = groups.map(({ project, projectDisks, matches }) => {
    let meta;
    if (query) {
      const names = matches.slice(0, 3).map((disk) => disk.name).join(', ');
      meta = `Найдено: ${names}${matches.length > 3 ? ` +${matches.length - 3}` : ''}`;
    } else if (isArchive) {
      meta = `${projectDisks.length} ${plural(projectDisks.length, 'носитель', 'носителя', 'носителей')} отдано`;
    } else {
      meta = `${projectDisks.length} ${plural(projectDisks.length, 'носитель', 'носителя', 'носителей')} в работе`;
    }
    return `<button type="button" class="b-project" data-action="B-open-project" data-id="${project.id}">
      <span class="b-project__badge" style="background:${project.tone};color:${project.ink}">${project.initials}</span>
      <span class="b-project__body">
        <span class="b-project__name">${escapeHtml(project.name)}</span>
        <span class="b-project__meta">${escapeHtml(meta)}</span>
      </span>
      <span class="b-project__thumbs">${projectDisks.slice(0, 3).map((disk) => photoThumb(disk.photo)).join('')}</span>
      <span class="b-project__chev">${icons.chevronRight}</span>
    </button>`;
  }).join('');

  const empty = `<div class="b-empty"><b>Ничего не найдено</b>Попробуйте другое название проекта или имя диска.</div>`;

  return `<div class="b-scroll">
    <div class="b-summary">
      <div class="b-summary__item"><b>${stats.inWork}</b><span>дисков в работе</span></div>
      <span class="b-summary__sep"></span>
      <div class="b-summary__item"><b>${stats.projects}</b><span>проектов</span></div>
    </div>
    ${bSearchHtml()}
    ${bSegHtml()}
    <div class="b-section-title">Проекты <span>${groups.length}</span></div>
    ${cards ? `<div class="b-projects">${cards}</div>` : empty}
  </div>`;
}

function bProjectContent(project) {
  const b = state.B;
  const isArchive = b.tab === 'archive';
  const list = disks.filter((disk) => disk.projectId === project.id && disk.status === (isArchive ? 'archive' : 'work'));

  const rows = list.map((disk) => {
    const interactive = disk.status === 'work';
    const actionAttrs = interactive ? `data-action="B-open-return" data-id="${disk.id}" role="button" tabindex="0"` : '';
    const right = interactive
      ? `<span class="b-disk__action">Отдать</span>`
      : `<span class="b-badge b-badge--archive">Отдан ${escapeHtml(disk.returnedAt || '')}</span>`;
    return `<div class="b-disk" ${actionAttrs}>
      ${photoThumb(disk.photo, 'thumb--sm')}
      <div class="b-disk__body">
        <div class="b-disk__name">${escapeHtml(disk.name)}</div>
        <div class="b-disk__meta">${escapeHtml(disk.receivedAt)} · ${escapeHtml(disk.acceptedBy)}</div>
        ${disk.note ? `<div class="b-disk__note">${escapeHtml(disk.note)}</div>` : ''}
      </div>
      ${right}
    </div>`;
  }).join('');

  const empty = `<div class="b-empty"><b>${isArchive ? 'В архиве пока пусто' : 'Все носители отданы'}</b>${isArchive ? 'Отданные диски появятся здесь.' : 'Новый носитель появится здесь после приёма.'}</div>`;

  return `<div class="b-scroll b-detail">
    <div class="b-detail-head">
      <button type="button" class="b-back" data-action="B-back-projects" aria-label="Ко всем проектам">${icons.arrowLeft}</button>
      <div class="b-detail-title">
        <span class="b-eyebrow">Проект</span>
        <h1>${escapeHtml(project.name)}</h1>
      </div>
    </div>
    ${bSegHtml()}
    <div class="b-section-title">${isArchive ? 'Отданы' : 'В работе'} <span>${list.length}</span></div>
    ${rows ? `<div class="b-disks">${rows}</div>` : empty}
  </div>`;
}

function bSheetHtml() {
  const b = state.B;
  if (!b.sheet) return '';

  if (b.sheet.type === 'receive') {
    const photo = b.receivePhoto;
    return `<div class="sheet-backdrop" data-action="B-close-sheet"></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-label="Приём диска">
      <div class="sheet__handle"></div>
      <div class="sheet__head">
        <h2>Приём диска</h2>
        <button type="button" class="sheet__close" data-action="B-close-sheet" aria-label="Закрыть">×</button>
      </div>

      <div class="b-form-photo">
        <button type="button" class="b-photo-btn ${photo ? 'has-photo' : ''}" data-action="B-toggle-photo" aria-label="Добавить или заменить фото">
          ${photo ? `${photoThumb(photo)}<span class="b-photo-btn__hint">Заменить</span>` : `${icons.camera}<span>Фото</span>`}
        </button>
        <div class="b-form-meta">
          <div>Дата <b>${TODAY}</b></div>
          <div>Принял <b>Vladimir Papin</b></div>
        </div>
      </div>

      <label class="b-field">
        <span>Проект</span>
        <select data-model="B.receiveProject">${projectOptions(b.receiveProject)}</select>
      </label>

      <label class="b-field ${b.formError === 'name' ? 'is-invalid' : ''}">
        <span>Имя диска <em>обязательно</em></span>
        <input type="text" autocomplete="off" data-model="B.receiveName" data-focus="B-receive-name" placeholder="Например, A34" value="${escapeHtml(b.receiveName)}" />
      </label>

      <label class="b-field">
        <span>Примечание</span>
        <input type="text" autocomplete="off" data-model="B.receiveNote" placeholder="Что внутри, для кого…" value="${escapeHtml(b.receiveNote)}" />
      </label>

      ${b.formError === 'name' ? '<p class="form-error">Укажите имя диска — по нему его будут искать.</p>' : ''}
      <button type="button" class="b-submit b-submit--green" data-action="B-receive-submit">Принять диск</button>
    </div>`;
  }

  const disk = getDisk(b.sheet.diskId);
  if (!disk) return '';
  const project = getProject(disk.projectId);
  return `<div class="sheet-backdrop" data-action="B-close-sheet"></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Отдача диска">
    <div class="sheet__handle"></div>
    <div class="sheet__head">
      <h2>Отдача диска</h2>
      <button type="button" class="sheet__close" data-action="B-close-sheet" aria-label="Закрыть">×</button>
    </div>

    <div class="b-return-summary">
      ${photoThumb(disk.photo, 'thumb--sm')}
      <div>
        <b>${escapeHtml(disk.name)}</b>
        <span>${escapeHtml(project.name)} · принят ${escapeHtml(disk.receivedAt)}</span>
      </div>
    </div>

    <label class="b-field">
      <span>Примечание при отдаче</span>
      <textarea rows="3" data-model="B.returnNote" data-focus="B-return-note" placeholder="Кому и как отдаём, телефон курьера…">${escapeHtml(b.returnNote)}</textarea>
    </label>

    <button type="button" class="b-submit b-submit--orange" data-action="B-return-submit">Отдать заказчику</button>
  </div>`;
}

function renderB() {
  const b = state.B;
  const project = b.projectId ? projects.find((item) => item.id === b.projectId) : null;
  const content = project ? bProjectContent(project) : bHomeContent();
  return `<section class="v v-b" aria-label="Вариант B — по проектам">
    <header class="b-top">
      ${logo('logo--sm')}
      <div class="b-top__right"><span class="b-top__role">Учёт носителей</span><span class="b-avatar">VP</span></div>
    </header>
    ${content}
    <button type="button" class="b-fab" data-action="B-open-receive">${icons.plus}<span>Принять</span></button>
    ${b.sheet ? bSheetHtml() : ''}
    ${toastHtml()}
  </section>`;
}

/* ================================================================== */
/* VARIANT C — «Пульт действий»                                        */
/* ================================================================== */

function cTopbar() {
  return `<header class="c-top">
    ${logo('logo--sm')}
    <div class="c-top__right"><span class="c-avatar">VP</span></div>
  </header>`;
}

function cSearchHtml(kind, value, placeholder, compact = false) {
  const clearAction = `C-clear-${kind.slice(2)}`;
  return `<div class="c-search ${compact ? 'c-search--compact' : ''}">
    ${icons.search}
    <input type="text" autocomplete="off" aria-label="${escapeHtml(placeholder)}" data-input="${kind}" data-focus="${kind}" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(value)}" />
    ${value ? `<button type="button" class="c-search__clear" data-action="${clearAction}" aria-label="Очистить поиск">×</button>` : ''}
  </div>`;
}

function cFeedHtml() {
  return events.slice(0, 4).map((event) => {
    const isIn = event.type === 'in';
    return `<article class="c-feed__item">
      <span class="c-feed__icon ${isIn ? 'is-in' : 'is-out'}">${isIn ? icons.arrowDown : icons.ejectSm}</span>
      <div class="c-feed__body">
        <b>${escapeHtml(event.diskName)}</b> ${isIn ? 'принят' : 'отдан заказчику'}
        <span class="c-feed__project">· ${escapeHtml(event.projectName)}</span>
        <span class="c-feed__time">${escapeHtml(event.time)}</span>
      </div>
      ${photoThumb(event.photo, 'thumb--xs')}
    </article>`;
  }).join('');
}

function cQuickResults() {
  const query = state.C.query.trim().toLowerCase();
  if (!query) return '';
  const matches = disks.filter((disk) => {
    const project = getProject(disk.projectId);
    return disk.name.toLowerCase().includes(query) || project.name.toLowerCase().includes(query);
  }).slice(0, 5);

  if (!matches.length) {
    return `<div class="c-quick c-quick--empty">Ничего не найдено. Попробуйте имя диска или название проекта.</div>`;
  }

  const rows = matches.map((disk) => {
    const isWork = disk.status === 'work';
    return `<button type="button" class="c-quick__row" data-action="C-quick-open" data-id="${disk.id}">
      ${photoThumb(disk.photo)}
      <span class="c-quick__body"><b>${escapeHtml(disk.name)}</b><span>${escapeHtml(getProject(disk.projectId).name)}</span></span>
      <span class="c-pill ${isWork ? 'c-pill--work' : 'c-pill--archive'}">${isWork ? 'В работе' : 'Отдан'}</span>
      ${icons.chevronRight}
    </button>`;
  }).join('');

  return `<div class="c-quick"><div class="c-quick__title">Найдено ${matches.length}</div>${rows}</div>`;
}

function cHomeContent() {
  const c = state.C;
  return `<div class="c-scroll">
    ${cTopbar()}
    <div class="c-welcome">
      <h1>Что нужно сделать?</h1>
      <p>Учёт носителей · ${stats.inWork} в работе · ${stats.projects} проектов</p>
    </div>

    ${cSearchHtml('c-query', c.query, 'Найти диск или проект')}
    ${cQuickResults()}

    <div class="c-actions">
      <button type="button" class="c-action c-action--in" data-action="C-open-receive">
        <span class="c-action__icon">${icons.cameraPlus}</span>
        <span class="c-action__title">Принять диск</span>
        <span class="c-action__sub">Фото, проект, имя</span>
      </button>
      <button type="button" class="c-action c-action--out" data-action="C-open-return-pick">
        <span class="c-action__icon">${icons.eject}</span>
        <span class="c-action__title">Отдать диск</span>
        <span class="c-action__sub">Выбрать из списка</span>
      </button>
    </div>

    <div class="c-section-head">
      <h2>Последние действия</h2>
      <button type="button" class="c-link" data-action="C-tab" data-tab="registry">Весь реестр</button>
    </div>
    <div class="c-feed">${cFeedHtml()}</div>
  </div>`;
}

function cRegistryContent() {
  const c = state.C;
  const query = c.registryQuery.trim().toLowerCase();
  const filter = c.registryFilter;
  const list = disks.filter((disk) => {
    const project = getProject(disk.projectId);
    const statusOk = filter === 'all' || disk.status === filter;
    const queryOk = !query || disk.name.toLowerCase().includes(query) || project.name.toLowerCase().includes(query) || disk.acceptedBy.toLowerCase().includes(query);
    return statusOk && queryOk;
  });

  const chips = [
    { key: 'all', label: 'Все' },
    { key: 'work', label: 'В работе' },
    { key: 'archive', label: 'Отданы' },
  ].map((chip) => `<button type="button" class="c-chip ${filter === chip.key ? 'is-active' : ''}" data-action="C-chip" data-value="${chip.key}">${chip.label}</button>`).join('');

  const rows = list.map((disk) => {
    const isWork = disk.status === 'work';
    return `<button type="button" class="c-reg-row" data-action="C-reg-open" data-id="${disk.id}">
      ${photoThumb(disk.photo, 'thumb--sm')}
      <span class="c-reg-row__body">
        <b>${escapeHtml(disk.name)}</b>
        <span>${escapeHtml(getProject(disk.projectId).name)}</span>
        <small>${escapeHtml(disk.receivedAt)} · ${escapeHtml(disk.acceptedBy)}</small>
      </span>
      <span class="c-pill ${isWork ? 'c-pill--work' : 'c-pill--archive'}">${isWork ? 'В работе' : 'Отдан'}</span>
    </button>`;
  }).join('');

  return `<div class="c-scroll">
    ${cTopbar()}
    <div class="c-reg-head"><h1>Реестр</h1><span>${list.length} из ${disks.length}</span></div>
    ${cSearchHtml('c-reg-query', c.registryQuery, 'Имя диска, проект, кто принял', true)}
    <div class="c-chips">${chips}</div>
    ${rows ? `<div class="c-reg-list">${rows}</div>` : `<div class="c-empty"><b>Ничего не найдено</b>Измените запрос или выберите другой фильтр.</div>`}
  </div>`;
}

function cFlowTop(title, backAction, subtitle) {
  return `<header class="c-flow-top">
    <button type="button" class="c-back" data-action="${backAction}" aria-label="Назад">${icons.arrowLeft}</button>
    <div>
      <h1>${escapeHtml(title)}</h1>
      ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
    </div>
  </header>`;
}

function cReceiveContent() {
  const c = state.C;
  const photo = c.receivePhoto;
  return `<div class="c-flow">
    ${cFlowTop('Приём диска', 'C-go-home', 'Карточка появится в реестре, а в чат уйдёт сообщение')}
    <div class="c-scroll c-scroll--flow">
      <button type="button" class="c-drop ${photo ? 'has-photo' : ''}" data-action="C-toggle-photo" aria-label="Добавить или заменить фото">
        ${photo
          ? `${photoThumb(photo, 'thumb--drop')}<span class="c-drop__overlay">Заменить фото</span>`
          : `<span class="c-drop__icon">${icons.cameraPlus}</span><span class="c-drop__title">Добавить фото</span><span class="c-drop__hint">Нажмите, чтобы выбрать из галереи</span>`}
      </button>

      <div class="c-metapills">
        <span>Дата: <b>${TODAY}</b></span>
        <span>Принял: <b>Vladimir Papin</b></span>
      </div>

      <label class="c-field">
        <span>Проект</span>
        <select data-model="C.receiveProject">${projectOptions(c.receiveProject)}</select>
      </label>

      <label class="c-field ${c.formError === 'name' ? 'is-invalid' : ''}">
        <span>Имя диска <em>обязательно</em></span>
        <input type="text" autocomplete="off" data-model="C.receiveName" data-focus="C-receive-name" placeholder="Например, A34" value="${escapeHtml(c.receiveName)}" />
      </label>

      <label class="c-field">
        <span>Примечание при приёме</span>
        <textarea rows="2" data-model="C.receiveNote" placeholder="Что внутри, для кого…">${escapeHtml(c.receiveNote)}</textarea>
      </label>
    </div>
    <div class="c-footer">
      <button type="button" class="c-primary c-primary--green" data-action="C-receive-submit">${icons.cameraPlus}<span>Принять диск</span></button>
    </div>
  </div>`;
}

function cReturnPickContent() {
  const c = state.C;
  const query = c.pickQuery.trim().toLowerCase();
  const list = disks.filter((disk) => {
    if (disk.status !== 'work') return false;
    if (!query) return true;
    return disk.name.toLowerCase().includes(query) || getProject(disk.projectId).name.toLowerCase().includes(query);
  });

  const rows = list.map((disk) => `<button type="button" class="c-pick-row" data-action="C-pick-disk" data-id="${disk.id}">
    ${photoThumb(disk.photo, 'thumb--sm')}
    <span class="c-pick-row__body">
      <b>${escapeHtml(disk.name)}</b>
      <span>${escapeHtml(getProject(disk.projectId).name)}</span>
      <small>принят ${escapeHtml(disk.receivedAt)} · ${escapeHtml(disk.acceptedBy)}</small>
    </span>
    <span class="c-pick-row__arrow">${icons.ejectSm}</span>
  </button>`).join('');

  return `<div class="c-flow">
    ${cFlowTop('Отдача диска', 'C-go-home', 'Выберите диск, который отдаём заказчику')}
    <div class="c-scroll c-scroll--flow">
      ${cSearchHtml('c-pick-query', c.pickQuery, 'Найти диск по имени или проекту', true)}
      ${rows
        ? `<div class="c-pick-list">${rows}</div>`
        : `<div class="c-empty"><b>Ничего не найдено</b>${query ? 'Попробуйте другое имя диска или проект.' : 'Все диски уже отданы заказчику.'}</div>`}
    </div>
  </div>`;
}

function cReturnConfirmContent() {
  const c = state.C;
  const disk = getDisk(c.pickedId);
  if (!disk || disk.status !== 'work') return cReturnPickContent();
  const project = getProject(disk.projectId);

  return `<div class="c-flow">
    ${cFlowTop('Отдача диска', 'C-return-back', 'Проверьте карточку и добавьте примечание')}
    <div class="c-scroll c-scroll--flow">
      <div class="c-return-hero">
        ${photoThumb(disk.photo, 'thumb--lg')}
        <div class="c-return-hero__name">Отдаём диск <b>${escapeHtml(disk.name)}</b></div>
        <span class="c-chip-project">${escapeHtml(project.name)}</span>
      </div>

      <div class="c-info-card">
        <div><span>Дата приема</span><b>${escapeHtml(disk.receivedAt)}</b></div>
        <div><span>Принял</span><b>${escapeHtml(disk.acceptedBy)}</b></div>
        ${disk.note ? `<div class="c-info-card__note"><span>Примечание при приёме</span><b>${escapeHtml(disk.note)}</b></div>` : ''}
      </div>

      <label class="c-field">
        <span>Примечание при отдаче</span>
        <textarea rows="3" data-model="C.returnNote" data-focus="C-return-note" placeholder="Кому и как отдаём, телефон курьера…">${escapeHtml(c.returnNote)}</textarea>
      </label>
    </div>

    <div class="c-footer">
      <button type="button" class="c-primary c-primary--orange" data-action="C-return-submit">${icons.ejectSm}<span>Отдать заказчику</span></button>
      <button type="button" class="c-secondary" data-action="C-return-back">Выбрать другой диск</button>
    </div>
  </div>`;
}

function cHelpContent() {
  return `<div class="c-scroll">
    ${cTopbar()}
    <div class="c-reg-head"><h1>Помощь</h1></div>
    <div class="c-help-card">
      <h2>Принять диск</h2>
      <ol>
        <li>Нажмите «Принять диск» на пульте.</li>
        <li>Добавьте фото, выберите проект и укажите имя диска.</li>
        <li>Нажмите «Принять диск» — запись появится в реестре, а в чат уйдёт сообщение.</li>
      </ol>
    </div>
    <div class="c-help-card">
      <h2>Отдать заказчику</h2>
      <ol>
        <li>Нажмите «Отдать диск» и выберите носитель из списка или через поиск.</li>
        <li>Проверьте карточку и добавьте примечание об отдаче.</li>
        <li>Нажмите «Отдать заказчику» — диск перейдёт в архив.</li>
      </ol>
    </div>
    <div class="c-help-card c-help-card--soft">
      После каждого действия в чат уходит сообщение. Исправить или удалить запись может администратор в веб-интерфейсе.
    </div>
  </div>`;
}

function cTabbar() {
  const tabs = [
    { key: 'home', label: 'Пульт', icon: icons.pulse },
    { key: 'registry', label: 'Реестр', icon: icons.list },
    { key: 'help', label: 'Помощь', icon: icons.help },
  ];
  return `<nav class="c-tabbar" aria-label="Разделы">${tabs.map((tab) => `
    <button type="button" class="c-tab ${state.C.screen === tab.key ? 'is-active' : ''}" data-action="C-tab" data-tab="${tab.key}">
      <span class="c-tab__icon">${tab.icon}</span><span>${tab.label}</span>
    </button>`).join('')}</nav>`;
}

function renderC() {
  const c = state.C;
  const tabScreens = ['home', 'registry', 'help'];
  let inner;
  if (c.screen === 'registry') inner = cRegistryContent();
  else if (c.screen === 'help') inner = cHelpContent();
  else if (c.screen === 'receive') inner = cReceiveContent();
  else if (c.screen === 'returnPick') inner = cReturnPickContent();
  else if (c.screen === 'returnConfirm') inner = cReturnConfirmContent();
  else inner = cHomeContent();

  const showTabs = tabScreens.includes(c.screen);
  return `<section class="v v-c" aria-label="Вариант C — пульт действий">${inner}${toastHtml()}${showTabs ? cTabbar() : ''}</section>`;
}

/* ================================================================== */
/* Render, variant switcher & events                                   */
/* ================================================================== */

function renderSwitcher() {
  const variant = variants[state.variant] || variants.A;
  switcher.innerHTML = `
    <span class="proto-tag">prototype</span>
    <button type="button" data-proto="prev" aria-label="Предыдущий вариант">‹</button>
    <span class="proto-label"><b>${variant.key}</b> · ${escapeHtml(variant.name)}</span>
    <button type="button" data-proto="next" aria-label="Следующий вариант">›</button>
  `;
}

function render(options = {}) {
  const active = document.activeElement;
  let carry = null;
  if (options.focusId) {
    carry = { id: options.focusId, start: null, end: null };
  } else if (active && app.contains(active) && active.dataset && active.dataset.focus) {
    carry = { id: active.dataset.focus, start: active.selectionStart, end: active.selectionEnd };
  }

  const variant = variants[state.variant] || variants.A;
  app.innerHTML = variant.render();
  app.dataset.variant = variant.key;

  if (carry) {
    const field = app.querySelector(`[data-focus="${carry.id}"]`);
    if (field) {
      field.focus({ preventScroll: true });
      if (typeof carry.start === 'number' && typeof field.setSelectionRange === 'function') {
        try { field.setSelectionRange(carry.start, carry.end); } catch (_) { /* some input types reject selection */ }
      }
    }
  }
  renderSwitcher();
}

function variantFromUrl() {
  try {
    const value = new URLSearchParams(window.location.search).get('variant');
    const key = value ? value.toUpperCase() : 'A';
    return key in variants ? key : 'A';
  } catch (_) {
    return 'A';
  }
}

function setVariant(key) {
  if (!(key in variants)) return;
  state.variant = key;
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('variant', key);
    window.history.replaceState(null, '', url.toString());
  } catch (_) {
    /* file:// origins can reject history updates — switching still works in memory */
  }
  render();
}

function cycleVariant(step) {
  const currentIndex = variantOrder.indexOf(state.variant);
  const nextIndex = (currentIndex + step + variantOrder.length) % variantOrder.length;
  setVariant(variantOrder[nextIndex]);
}

function handleAction(action, id, target) {
  const a = state.A;
  const b = state.B;
  const c = state.C;

  switch (action) {
    /* Variant A */
    case 'A-tab':
      a.screen = target.dataset.tab || 'work';
      render();
      break;
    case 'A-nav-receive':
      resetReceive(a);
      a.screen = 'receive';
      render();
      break;
    case 'A-nav-return': {
      const disk = getDisk(id);
      if (!disk || disk.status !== 'work') return;
      a.selectedDiskId = disk.id;
      a.returnNote = '';
      a.screen = 'return';
      render();
      break;
    }
    case 'A-archive-eject': {
      const disk = getDisk(id);
      if (disk) showToast('Диск уже отдан заказчику.', `${disk.name} · ${getProject(disk.projectId).name}, ${disk.returnedAt || 'архив'}`);
      break;
    }
    case 'A-toggle-photo':
      cyclePhoto(a);
      render();
      break;
    case 'A-receive-submit':
      submitReceive('A');
      break;
    case 'A-return-submit':
      submitReturn('A', a.selectedDiskId);
      break;
    case 'A-cancel':
      a.screen = 'work';
      a.formError = null;
      render();
      break;

    /* Variant B */
    case 'B-tab':
      b.tab = target.dataset.tab || 'work';
      render();
      break;
    case 'B-open-project':
      b.projectId = id;
      b.query = '';
      render();
      break;
    case 'B-back-projects':
      b.projectId = null;
      render();
      break;
    case 'B-clear-search':
      b.query = '';
      render({ focusId: 'b-search' });
      break;
    case 'B-open-receive':
      resetReceive(b);
      b.receiveProject = b.projectId && projects.some((project) => project.id === b.projectId) ? b.projectId : projects[0].id;
      b.sheet = { type: 'receive' };
      render();
      break;
    case 'B-open-return': {
      const disk = getDisk(id);
      if (!disk || disk.status !== 'work') return;
      b.returnNote = '';
      b.sheet = { type: 'return', diskId: disk.id };
      render();
      break;
    }
    case 'B-close-sheet':
      b.sheet = null;
      render();
      break;
    case 'B-toggle-photo':
      cyclePhoto(b);
      render();
      break;
    case 'B-receive-submit':
      submitReceive('B');
      break;
    case 'B-return-submit':
      if (b.sheet) submitReturn('B', b.sheet.diskId);
      break;

    /* Variant C */
    case 'C-tab':
      c.screen = target.dataset.tab || 'home';
      render();
      break;
    case 'C-go-home':
      c.screen = 'home';
      c.query = '';
      c.formError = null;
      render();
      break;
    case 'C-open-receive':
      resetReceive(c);
      c.screen = 'receive';
      render();
      break;
    case 'C-toggle-photo':
      cyclePhoto(c);
      render();
      break;
    case 'C-receive-submit':
      submitReceive('C');
      break;
    case 'C-clear-query':
      c.query = '';
      render({ focusId: 'c-query' });
      break;
    case 'C-clear-reg-query':
      c.registryQuery = '';
      render({ focusId: 'c-reg-query' });
      break;
    case 'C-clear-pick-query':
      c.pickQuery = '';
      render({ focusId: 'c-pick-query' });
      break;
    case 'C-chip':
      c.registryFilter = target.dataset.value || 'all';
      render();
      break;
    case 'C-quick-open':
    case 'C-reg-open': {
      const disk = getDisk(id);
      if (!disk) return;
      if (disk.status === 'work') {
        c.pickedId = disk.id;
        c.returnNote = '';
        c.screen = 'returnConfirm';
        render();
      } else {
        showToast('Диск уже отдан заказчику.', `${disk.name} · ${getProject(disk.projectId).name}, ${disk.returnedAt || 'архив'}`);
      }
      break;
    }
    case 'C-open-return-pick':
      c.screen = 'returnPick';
      c.pickQuery = '';
      c.pickedId = null;
      render();
      break;
    case 'C-pick-disk': {
      const disk = getDisk(id);
      if (!disk || disk.status !== 'work') return;
      c.pickedId = disk.id;
      c.returnNote = '';
      c.screen = 'returnConfirm';
      render();
      break;
    }
    case 'C-return-back':
      c.screen = 'returnPick';
      c.pickQuery = '';
      c.pickedId = null;
      render();
      break;
    case 'C-return-submit':
      submitReturn('C', c.pickedId);
      break;
    default:
      break;
  }
}

app.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target || !app.contains(target)) return;
  handleAction(target.dataset.action, target.dataset.id, target);
});

app.addEventListener('input', (event) => {
  const target = event.target;
  if (!target || !target.dataset) return;
  if (target.dataset.model) {
    setPath(state, target.dataset.model, target.value);
    return;
  }
  const kind = target.dataset.input;
  if (!kind) return;
  if (kind === 'b-search') state.B.query = target.value;
  else if (kind === 'c-query') state.C.query = target.value;
  else if (kind === 'c-reg-query') state.C.registryQuery = target.value;
  else if (kind === 'c-pick-query') state.C.pickQuery = target.value;
  else return;
  render();
});

app.addEventListener('change', (event) => {
  const target = event.target;
  if (target && target.dataset && target.dataset.model) setPath(state, target.dataset.model, target.value);
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.B.sheet) {
    state.B.sheet = null;
    render();
    return;
  }
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const target = event.target;
  const tag = target && target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable)) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  cycleVariant(event.key === 'ArrowRight' ? 1 : -1);
});

switcher.addEventListener('click', (event) => {
  const button = event.target.closest('[data-proto]');
  if (!button) return;
  cycleVariant(button.dataset.proto === 'next' ? 1 : -1);
});

window.addEventListener('popstate', () => {
  const key = variantFromUrl();
  if (key !== state.variant) {
    state.variant = key;
    render();
  }
});

state.variant = variantFromUrl();
render();



