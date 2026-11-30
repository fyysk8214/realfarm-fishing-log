'use strict';

const byId = id => document.getElementById(id);
const format = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 3 });
const percent = new Intl.NumberFormat('ko-KR', { style: 'percent', maximumFractionDigits: 2 });
const form = byId('catch-form');
const regionSelect = byId('entry-region');
const fishInput = byId('fish-name');
const options = byId('fish-options');
const saveButton = form.querySelector('button[type="submit"]');
const publicTab = byId('public-tab');
const privateTab = byId('private-tab');
const operatorTab = byId('operator-tab');
const privateForm = byId('private-form');
const personalControls = byId('personal-controls');
const personalRegion = byId('personal-region');
const statistics = byId('statistics');
const total = byId('total');
let catalog;
let activeOption = -1;
let shownFish = [];
let personalIdentity;
let activeRegion;
let dashboardView = 'public';
let requestVersion = 0;
let pendingRecord;
let rankingVersion = 0;
const charts = [];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function api(path, body) {
  const response = await fetch('/api/' + path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || '서버 연결을 확인해 주세요.');
  return data;
}

function status(node, message, error = false) {
  node.textContent = message;
  node.hidden = message === '';
  node.classList.toggle('error', error);
}

function closeOptions() {
  options.hidden = true;
  fishInput.setAttribute('aria-expanded', 'false');
  fishInput.removeAttribute('aria-activedescendant');
}

function selectFish(name) {
  fishInput.value = name;
  fishInput.setCustomValidity('');
  fishInput.focus();
  closeOptions();
}

function showOptions() {
  const fish = catalog.regions.find(region => region.id === regionSelect.value)?.fish ?? [];
  shownFish = fish.filter(name => name.includes(fishInput.value.trim()));
  options.replaceChildren();
  activeOption = -1;
  fishInput.removeAttribute('aria-activedescendant');
  shownFish.forEach((name, index) => {
    const option = element('li', '', name);
    option.id = 'fish-option-' + index;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');
    option.addEventListener('pointerdown', event => event.preventDefault());
    option.addEventListener('click', () => selectFish(name));
    options.append(option);
  });
  if (!shownFish.length) {
    const empty = element('li', '', '일치하는 어종이 없어요.');
    empty.setAttribute('role', 'option');
    empty.setAttribute('aria-disabled', 'true');
    options.append(empty);
  }
  options.hidden = false;
  fishInput.setAttribute('aria-expanded', 'true');
}

fishInput.addEventListener('focus', showOptions);
fishInput.addEventListener('click', showOptions);
fishInput.addEventListener('blur', closeOptions);
fishInput.addEventListener('input', () => {
  fishInput.setCustomValidity('');
  showOptions();
});
fishInput.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeOptions();
  if (event.key === 'Enter' && !options.hidden && activeOption >= 0) {
    event.preventDefault();
    selectFish(shownFish[activeOption]);
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  if (options.hidden) showOptions();
  if (!shownFish.length) return;
  options.children[activeOption]?.setAttribute('aria-selected', 'false');
  const last = shownFish.length - 1;
  activeOption = event.key === 'ArrowDown' ? Math.min(last, activeOption + 1) : activeOption <= 0 ? last : activeOption - 1;
  const option = options.children[activeOption];
  option.setAttribute('aria-selected', 'true');
  fishInput.setAttribute('aria-activedescendant', option.id);
  option.scrollIntoView({ block: 'nearest' });
});

function changeEntryRegion() {
  const region = catalog.regions.find(region => region.id === regionSelect.value);
  fishInput.value = '';
  fishInput.setCustomValidity('');
  closeOptions();
  fishInput.disabled = !region?.fish.length;
  saveButton.disabled = fishInput.disabled;
  byId('catalog-status').textContent = region && !region.fish.length ? '이 해역의 어종 목록은 데이터 준비중이에요.' : '';
}
regionSelect.addEventListener('change', changeEntryRegion);

form.addEventListener('wheel', event => {
  if (event.target.matches('input[type="number"]:focus')) event.preventDefault();
}, { passive: false });

form.addEventListener('keydown', event => {
  if (event.target.matches('input[type="number"]') &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown')) event.preventDefault();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (saveButton.disabled) return;
  const fields = new FormData(form);
  const region = catalog.regions.find(region => region.id === fields.get('region'));
  const fish = fishInput.value.trim();
  if (!region?.fish.includes(fish)) {
    fishInput.setCustomValidity('목록에 있는 물고기 이름을 선택해 주세요.');
    fishInput.reportValidity();
    return;
  }
  const record = { region: region.id, fish };
  for (const key of ['hp', 'grade', 'length', 'exp', 'price']) record[key] = Number(fields.get(key));
  record.rewards = catalog.rewards.map((_, index) => Number(fields.get('reward-' + index)));
  const player = fields.get('player').trim();
  const code = fields.get('code');
  if (Boolean(player) !== Boolean(code.trim())) {
    status(byId('entry-status'), '레알팜 아이디와 기록실 코드를 함께 입력해 주세요.', true);
    return;
  }
  if (player) Object.assign(record, { player, code });
  const signature = JSON.stringify(record);
  if (pendingRecord?.signature !== signature) pendingRecord = { signature, id: crypto.randomUUID() };
  record.id = pendingRecord.id;
  saveButton.disabled = true;
  regionSelect.disabled = true;
  const message = byId('entry-status');
  status(message, '저장 중…');
  try {
    await api('catches', record);
    pendingRecord = undefined;
    form.reset();
    regionSelect.value = region.id;
    changeEntryRegion();
    status(message, record.player ? '전체 정보와 내 정보에 저장했어요.' : '전체 기록에 저장했어요.');
  } catch (error) {
    status(message, error.message, true);
  } finally {
    regionSelect.disabled = false;
    saveButton.disabled = fishInput.disabled;
  }
});

function route() {
  const page = location.hash.slice(1);
  activeRegion = catalog?.regions.find(region => page === 'region/' + region.id);
  const view = activeRegion ? 'dashboard' : ['entry', 'browse'].includes(page) ? page : 'home';
  for (const section of document.querySelectorAll('.view')) section.hidden = section.id !== view;
  for (const link of document.querySelectorAll('[data-nav]')) {
    if (link.dataset.nav === (view === 'dashboard' ? 'browse' : view)) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
  if (view === 'dashboard') {
    byId('region-title').textContent = activeRegion.name;
    personalRegion.replaceChildren(new Option(activeRegion.name, activeRegion.id), new Option('전체 해역', 'all'));
    setScope('public');
  } else {
    resetStatistics();
    if (view === 'home' && catalog) loadRanking();
  }
}

async function loadRanking() {
  const version = ++rankingVersion;
  const list = byId('ranking-list');
  const message = byId('ranking-status');
  try {
    const { ranking } = await api('ranking');
    if (version !== rankingVersion) return;
    status(message, ranking.length ? '' : '아직 랭킹에 등록된 기록이 없어요.');
    list.replaceChildren(...ranking.map(({ player, count }, index) => {
      const row = element('li');
      row.append(element('span', '', (index + 1) + '위'), element('span', '', player),
        element('strong', '', format.format(count) + '건'));
      return row;
    }));
  } catch {
    if (version !== rankingVersion) return;
    list.replaceChildren();
    status(message, '랭킹을 불러오지 못했어요.');
  }
}

function resetStatistics() {
  ++requestVersion;
  for (const chart of charts.splice(0)) chart.destroy();
  statistics.replaceChildren();
  statistics.hidden = true;
  total.hidden = true;
  status(byId('dash-status'), '');
}

function setScope(view) {
  dashboardView = view;
  const isPrivate = view === 'private';
  publicTab.setAttribute('aria-pressed', String(view === 'public'));
  privateTab.setAttribute('aria-pressed', String(isPrivate));
  operatorTab.setAttribute('aria-pressed', String(view === 'operator'));
  privateForm.reset();
  privateForm.hidden = !isPrivate || Boolean(personalIdentity);
  personalControls.hidden = !isPrivate || !personalIdentity;
  resetStatistics();
  if (!privateForm.hidden) privateForm.elements.player.focus();
  else loadStatistics();
}

publicTab.addEventListener('click', () => setScope('public'));
privateTab.addEventListener('click', () => setScope('private'));
operatorTab.addEventListener('click', () => setScope('operator'));
personalRegion.addEventListener('change', () => loadStatistics());
byId('change-personal').addEventListener('click', () => {
  personalIdentity = undefined;
  setScope('private');
});
privateForm.addEventListener('submit', event => {
  event.preventDefault();
  loadStatistics({ player: privateForm.elements.player.value, code: privateForm.elements.code.value });
});

async function loadStatistics(identity = personalIdentity) {
  resetStatistics();
  const version = requestVersion;
  const isPrivate = dashboardView === 'private';
  const isOperator = dashboardView === 'operator';
  const scope = isPrivate ? personalRegion.value : activeRegion.id;
  const message = byId('dash-status');
  status(message, '기록을 불러오는 중…');
  try {
    const path = 'catches/' + scope;
    const { records } = await (isPrivate ? api(path + '/private', identity) : api(isOperator ? path + '/operator' : path));
    if (version !== requestVersion) return;
    if (isPrivate) {
      personalIdentity = identity;
      privateForm.reset();
      privateForm.hidden = true;
      personalControls.hidden = false;
    }
    status(message, '');
    total.textContent = '총 데이터 ' + format.format(records.length) + '건';
    total.hidden = false;
    if (!records.length) {
      status(message, activeRegion.fish.length
        ? (isOperator ? '이 해역에 운영자 기록이 아직 없어요.' : '아직 저장된 기록이 없어요.')
        : '데이터 준비중');
      return;
    }
    renderStatistics(records, scope === 'all');
  } catch (error) {
    if (version !== requestVersion) return;
    if (isPrivate) {
      personalIdentity = undefined;
      privateForm.hidden = false;
      personalControls.hidden = true;
    }
    status(message, error.message, true);
  }
}

function plotCard(parent, title, description) {
  const card = element('section', 'panel chart-card');
  card.append(element('h2', '', title));
  if (description) card.append(element('p', '', description));
  parent.append(card);
  return card;
}

function canvas(parent, label) {
  const holder = element('div', 'plot');
  const drawing = element('canvas');
  drawing.setAttribute('role', 'img');
  drawing.setAttribute('aria-label', label);
  holder.append(drawing);
  parent.append(holder);
  return drawing;
}

const baseChart = {
  responsive: true,
  maintainAspectRatio: false,
  animation: false,
  plugins: { legend: { display: false } },
};
const countAxis = { beginAtZero: true, ticks: { precision: 0 }, title: { display: true, text: '기록 수' } };
const metrics = [
  { key: 'hp', label: '물고기 체력', unit: 'HP' },
  { key: 'length', label: '길이', unit: 'cm' },
  { key: 'exp', label: 'EXP', unit: 'EXP' },
  { key: 'price', label: '가격', unit: '골드' },
];

function plotDistribution(parent, records, { key, label, unit }) {
  const values = records.map(record => record[key]);
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
    sum += value;
  }
  const bins = min === max ? 1 : Math.min(32, Math.max(12, Math.ceil(Math.sqrt(values.length) * 2)));
  const step = (max - min) / bins;
  const counts = Array(bins).fill(0);
  for (const value of values) {
    counts[step ? Math.min(bins - 1, Math.floor((value - min) / step)) : 0]++;
  }
  const ranges = counts.map((_, i) => {
    if (!step) return format.format(min);
    return format.format(min + step * i) + ' ~ ' + format.format(min + step * (i + 1));
  });
  const average = '평균 ' + format.format(sum / values.length) + ' ' + unit;
  const card = plotCard(parent, label + ' 분포', average);
  charts.push(new Chart(canvas(card, label + ' 분포. ' + average), {
    type: 'line',
    data: {
      labels: counts.map((_, i) => format.format(step ? min + step * (i + 0.5) : min)),
      datasets: [
        { label: '기록 수', data: counts, borderColor: '#1c6553', pointRadius: bins === 1 ? 5 : 1.6, borderWidth: 2 },
        { type: 'bar', data: counts, backgroundColor: '#91c8b25c', categoryPercentage: 1, barPercentage: 0.95 },
      ],
    },
    options: {
      ...baseChart,
      interaction: { mode: 'index', intersect: false },
      scales: { x: { offset: true, ticks: { maxTicksLimit: 7 }, title: { display: true, text: unit } }, y: countAxis },
      plugins: {
        ...baseChart.plugins,
        tooltip: {
          filter: item => item.datasetIndex === 0,
          callbacks: { title: items => ranges[items[0].dataIndex] + ' ' + unit },
        },
      },
    },
  }));
}

function plotGrades(parent, records) {
  const card = plotCard(parent, '등급 분포');
  const layout = element('div', 'grade-layout');
  const legend = element('div', 'grade-legend');
  const counts = new Map();
  records.forEach(({ grade }) => counts.set(grade, (counts.get(grade) ?? 0) + 1));
  const grades = [...counts.keys()].sort((a, b) => a - b);
  const colors = grades.map((_, i) => 'hsl(' + (155 + i * 137.5) % 360 + ' 53% 42%)');
  card.append(layout);
  const chart = new Chart(canvas(layout, '등급 분포 원그래프'), {
    type: 'pie',
    data: {
      labels: grades.map(grade => grade + '등급'),
      datasets: [{ data: grades.map(grade => counts.get(grade)), backgroundColor: colors, hoverOffset: 5 }],
    },
    options: {
      ...baseChart,
      plugins: { ...baseChart.plugins, tooltip: { callbacks: {
        label: context => format.format(context.raw) + '건 (' + percent.format(context.raw / records.length) + ')',
      } } },
    },
  });
  charts.push(chart);
  grades.forEach((grade, i) => {
    const row = element('button');
    row.type = 'button';
    const name = element('span');
    const color = element('span', 'swatch');
    color.style.setProperty('--swatch', colors[i]);
    const share = percent.format(counts.get(grade) / records.length);
    row.title = grade + '등급 · ' + format.format(counts.get(grade)) + ' / ' + format.format(records.length) + '건';
    name.append(color, grade + '등급');
    row.append(name, element('strong', '', share));
    const activate = active => {
      const items = active ? [{ datasetIndex: 0, index: i }] : [];
      chart.setActiveElements(items);
      chart.tooltip.setActiveElements(items, { x: chart.width / 2, y: chart.height / 2 });
      chart.update('none');
    };
    row.addEventListener('mouseenter', () => activate(true));
    row.addEventListener('mouseleave', () => activate(false));
    row.addEventListener('focus', () => activate(true));
    row.addEventListener('blur', () => activate(false));
    legend.append(row);
  });
  layout.append(legend);
}

function plotComparison(parent, records, metric) {
  const title = '등급과 ' + metric.label + ' 비교';
  const card = plotCard(parent, title);
  const points = records.map(record => ({ x: record.grade, y: record[metric.key], fish: record.fish }));
  charts.push(new Chart(canvas(card, title + ' 산점도'), {
    type: 'scatter',
    data: { datasets: [{ data: points, backgroundColor: '#286856a0', pointRadius: 3 }] },
    options: {
      ...baseChart,
      scales: {
        x: { ticks: { precision: 0 }, title: { display: true, text: '등급' } },
        y: { title: { display: true, text: metric.unit } },
      },
      plugins: { ...baseChart.plugins, tooltip: { callbacks: {
        label: ({ raw }) => raw.fish + ' · ' + raw.x + '등급 · ' + format.format(raw.y) + ' ' + metric.unit,
      } } },
    },
  }));
}

function renderStatistics(records, allRegions) {
  statistics.hidden = false;
  const grid = element('div', 'chart-grid');
  statistics.append(grid);
  for (const metric of metrics) plotDistribution(grid, records, metric);
  plotGrades(grid, records);
  plotComparison(grid, records, metrics[0]);
  plotComparison(grid, records, metrics[3]);
  const report = element('section', 'panel reward-panel');
  report.append(element('h2', '', '추가 보상 획득률'), element('p', '', (allRegions ? '전체 해역의' : '이 해역의') + ' 포획 기록 중 해당 보상을 1개 이상 얻은 비율'));
  catalog.rewards.forEach((name, i) => {
    const received = records.filter(record => record.rewards[i] > 0).length;
    const rate = received / records.length;
    const row = element('div', 'reward-row');
    const bar = element('progress');
    bar.max = 1;
    bar.value = rate;
    bar.setAttribute('aria-label', name + ' 획득률');
    row.append(element('span', '', name), bar, element('strong', '', percent.format(rate) + ' · ' + format.format(received) + '건'));
    report.append(row);
  });
  statistics.append(report);
}

function initialize(data) {
  catalog = data;
  regionSelect.append(new Option('해역을 선택하세요', ''));
  for (const region of catalog.regions) {
    regionSelect.append(new Option(region.name, region.id));
    const card = element('a', 'region-card');
    card.href = '#region/' + region.id;
    const description = element('span');
    description.append(element('strong', '', region.name), element('small', '', region.fish.length ? '도감 ' + region.fish.length + '종' : '데이터 준비중'));
    const arrow = element('span', 'arrow', '→');
    arrow.setAttribute('aria-hidden', 'true');
    card.append(description, arrow);
    byId('region-cards').append(card);
  }
  catalog.rewards.forEach((name, index) => {
    const label = element('label', '', name);
    const input = element('input');
    Object.assign(input, { type: 'number', min: '0', step: '1', value: '0', defaultValue: '0', name: 'reward-' + index });
    label.append(input);
    byId('reward-fields').append(label);
  });
  changeEntryRegion();
  route();
}

window.addEventListener('hashchange', route);
route();
api('catalog').then(initialize).catch(() => {
  const message = element('p', 'notice error', '어종 목록을 불러오지 못했어요. 새로고침해서 다시 시도해 주세요.');
  message.setAttribute('role', 'alert');
  document.querySelector('main').prepend(message);
});
