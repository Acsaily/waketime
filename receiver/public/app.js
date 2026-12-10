const $ = (id) => document.getElementById(id);
const API = '/admin/api/datasets';
let datasets = [];
let selectedId = null;
let versions = [];
let record = null;
let selectedRevision = null;
let pair = null;
let pairTimer;
let busy = false;
let authenticated = false;
let viewError = '';

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function button(text, work, style = 'secondary') {
  const el = node('button', text, style);
  el.type = 'button';
  el.addEventListener('click', () => run(work));
  return el;
}
function panel(title) {
  const section = node('section', undefined, 'panel');
  const heading = node('div', undefined, 'section-heading');
  heading.append(node('h2', title));
  section.append(heading);
  return { section, heading };
}
function notice(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}
function time(ms, timeZone) {
  if (ms == null) return '—';
  const options = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      ...options,
      ...(timeZone ? { timeZone } : {}),
    }).format(ms);
  } catch {
    return new Intl.DateTimeFormat('zh-CN', { ...options, timeZone: 'UTC' }).format(ms) + ' UTC';
  }
}
function duration(ms) {
  if (ms == null) return '—';
  const minutes = Math.floor(ms / 60000);
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}
function facts(entries) {
  const list = node('dl', undefined, 'facts');
  for (const [label, value] of entries) {
    const group = node('div');
    group.append(node('dt', label), node('dd', value));
    list.append(group);
  }
  return list;
}
function endpoint(id, tail = '') {
  return `${API}/${encodeURIComponent(id)}${tail}`;
}
function clearPair() {
  clearTimeout(pairTimer);
  pair = null;
}
function loggedOut(message = '') {
  authenticated = false;
  datasets = [];
  selectedId = null;
  versions = [];
  record = null;
  selectedRevision = null;
  viewError = '';
  clearPair();
  $('dataset-list').replaceChildren();
  $('detail').replaceChildren();
  $('dataset-name').value = '';
  $('password').value = '';
  $('management').hidden = true;
  $('logout').hidden = true;
  $('login').hidden = false;
  notice('status', '');
  notice('error', message);
}
class SessionExpired extends Error {}
async function request(path, method = 'GET', body, raw = false) {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(body === undefined
      ? {}
      : {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
  });
  if (response.status === 401 && path !== '/admin/login') {
    loggedOut(authenticated ? '登录已失效，请重新登录。' : '');
    throw new SessionExpired();
  }
  if (!response.ok) {
    const info = await response.json().catch(() => null);
    throw new Error(info?.error || `请求失败（HTTP ${response.status}）`);
  }
  if (raw) return response;
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
function lock() {
  document.querySelectorAll('button, input, textarea').forEach((el) => {
    if (!el.readOnly) el.disabled = busy;
  });
  $('management').setAttribute('aria-busy', String(busy));
}
async function run(work) {
  if (busy) return;
  busy = true;
  notice('status', '');
  notice('error', '');
  lock();
  try {
    await work();
  } catch (error) {
    if (!(error instanceof SessionExpired))
      notice('error', error.message || '无法连接接收端，请重试。');
  } finally {
    busy = false;
    lock();
  }
}

async function loadView(dataset, revision = null, focus = false) {
  record = null;
  selectedRevision = revision;
  viewError = '';
  try {
    if (revision !== null || dataset.hasMirror) {
      record = await request(
        endpoint(dataset.id, revision === null ? '/current' : `/history/${revision}`),
      );
    }
  } catch (error) {
    if (error instanceof SessionExpired) throw error;
    viewError = error.message;
  }
  render();
  if (focus) $('records-panel').focus();
}
async function selectDataset(id) {
  if (selectedId !== id) clearPair();
  selectedId = id;
  record = null;
  versions = [];
  selectedRevision = null;
  viewError = '';
  render();
  const dataset = datasets.find((item) => item.id === id);
  if (!dataset) return;
  const history = await request(endpoint(id, '/history'));
  versions = history.versions;
  await loadView(dataset);
}
async function refresh(preferredId = selectedId) {
  const data = await request(API);
  datasets = data.datasets;
  authenticated = true;
  $('login').hidden = true;
  $('management').hidden = false;
  $('logout').hidden = false;
  clearPair();
  const next = datasets.find((item) => item.id === preferredId) || datasets[0];
  await selectDataset(next?.id ?? null);
}
function renderList() {
  const list = $('dataset-list');
  list.replaceChildren();
  if (!datasets.length)
    list.append(node('p', '还没有数据集。创建一个数据集即可开始配对。', 'muted'));
  for (const dataset of datasets) {
    const item = button('', () => selectDataset(dataset.id), 'dataset');
    item.append(
      node('span', dataset.name),
      node(
        'small',
        `${dataset.cycleCount} 个周期 · ${dataset.hasMirror ? `版本 ${dataset.revision}` : '待首次同步'}`,
      ),
    );
    if (dataset.id === selectedId) item.setAttribute('aria-current', 'true');
    list.append(item);
  }
}
async function generatePair(dataset, mode) {
  if (
    mode === 'transfer' &&
    !window.confirm(
      `为“${dataset.name}”生成转移配对码？新手机成功配对后，旧手机将失去写权；新手机首次全量同步会替换当前镜像。请先在新手机完成手工恢复并核对记录。历史副本按保留设置保存。`,
    )
  )
    return;
  clearPair();
  render();
  pair = await request(endpoint(dataset.id, '/pair'), 'POST', { mode });
  pairTimer = setTimeout(
    () => {
      clearPair();
      $('pair-box')?.replaceWith(node('p', '配对码已到期，请重新生成。', 'muted'));
    },
    Math.max(0, pair.expiresAt - Date.now()),
  );
  render();
  $('pair-code')?.focus();
  $('pair-code')?.select();
}
function renderSettings(dataset) {
  const { section } = panel('配对与管理');
  section.id = 'settings-panel';
  const settings = node('div', undefined, 'settings');
  const pairing = node('div', undefined, 'setting');
  const mode = dataset.writer || dataset.hasMirror ? 'transfer' : 'new';
  pairing.append(
    node('h3', '手机写入授权'),
    node(
      'p',
      mode === 'transfer'
        ? '换机需先在新手机恢复并核对记录，再转移写权。转移后必须全量同步。'
        : '生成一次性配对码，交给准备同步的手机使用。',
      'muted',
    ),
  );
  const actions = node('div', undefined, 'actions');
  actions.append(
    button(
      mode === 'transfer' ? '生成转移配对码' : '生成新配对码',
      () => generatePair(dataset, mode),
      'primary',
    ),
  );
  // Revocation also invalidates unused pairing codes, even if no writer is present.
  actions.append(
    button('撤销写入授权', async () => {
      if (
        !window.confirm(
          `撤销“${dataset.name}”的手机写入授权及尚未使用的配对码？当前镜像和历史副本会保留。`,
        )
      )
        return;
      await request(endpoint(dataset.id, '/revoke'), 'POST');
      await refresh(dataset.id);
      notice('status', '写入授权已撤销。');
    }),
  );
  pairing.append(actions);
  if (pair) {
    const box = node('div', undefined, 'pair-box');
    box.id = 'pair-box';
    box.append(node('p', `有效至 ${time(pair.expiresAt)} · 一次性使用`));
    const label = node('label', '一次性配对码');
    label.htmlFor = 'pair-code';
    const input = node('textarea');
    input.id = 'pair-code';
    input.rows = 4;
    input.readOnly = true;
    input.value = pair.pairingCode;
    box.append(
      label,
      input,
      node(
        'p',
        '请通过可信渠道交给自己的手机。离开此数据集或刷新后，需要重新生成并核对此码。',
        'muted',
      ),
    );
    pairing.append(box);
  }
  const retention = node('div', undefined, 'setting');
  retention.append(
    node('h3', '历史保留设置'),
    node('p', '仅成功提交的业务变更生成历史副本。0 表示不保留历史，当前镜像仍保留。', 'muted'),
  );
  const form = node('form', undefined, 'retention');
  const field = node('div');
  const label = node('label', '历史保留份数');
  label.htmlFor = 'history-limit';
  const input = node('input');
  input.id = 'history-limit';
  input.type = 'number';
  input.min = '0';
  input.max = '100';
  input.step = '1';
  input.required = true;
  input.value = String(dataset.historyLimit);
  field.append(label, input);
  const save = node('button', '保存保留设置', 'secondary');
  save.type = 'submit';
  form.append(field, save);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const historyLimit = input.valueAsNumber;
      if (!Number.isInteger(historyLimit) || historyLimit < 0 || historyLimit > 100) return;
      if (
        historyLimit < dataset.historyLimit &&
        !window.confirm(`将历史保留份数减少为 ${historyLimit}？超出数量的旧副本将被删除。`)
      )
        return;
      await request(endpoint(dataset.id), 'PATCH', { historyLimit });
      await refresh(dataset.id);
      notice('status', '历史保留设置已保存。');
    });
  });
  retention.append(form);
  const danger = node('div', undefined, 'setting');
  danger.append(
    node('h3', '永久删除'),
    node(
      'p',
      '删除数据集还会删除其当前镜像、历史副本及手机写入授权。不会删除手机本地记录。',
      'muted',
    ),
  );
  danger.append(
    button(
      '删除数据集',
      async () => {
        if (
          !window.confirm(
            `永久删除“${dataset.name}”及其当前镜像、全部历史副本和授权？此操作无法撤回。`,
          )
        )
          return;
        await request(endpoint(dataset.id), 'DELETE');
        await refresh(null);
        notice('status', '数据集已删除。');
      },
      'danger',
    ),
  );
  settings.append(pairing, retention, danger);
  section.append(settings);
  return section;
}
async function download(dataset, revision = null) {
  const tail = revision === null ? '/current' : `/history/${revision}`;
  const response = await request(
    `${endpoint(dataset.id, tail)}?download=1`,
    'GET',
    undefined,
    true,
  );
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = node('a');
  link.href = url;
  const disposition = response.headers.get('Content-Disposition') || '';
  const filename = /filename="([^"\r\n]+)"/i.exec(disposition)?.[1];
  link.download =
    filename || `waketime-${revision === null ? 'current' : `revision-${revision}`}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function renderVersions(dataset) {
  const { section, heading } = panel('历史版本');
  section.id = 'history-panel';
  section.append(
    node('p', '每个版本都是完整业务 JSON，不是增量记录；无法在接收端回滚手机。', 'muted'),
  );
  if (dataset.hasMirror)
    heading.append(button('查看当前镜像', () => loadView(dataset, null, true)));
  if (!versions.length) section.append(node('p', '暂无历史版本。', 'muted'));
  const list = node('div', undefined, 'versions');
  for (const version of [...versions].sort((a, b) => b.revision - a.revision)) {
    const row = node('div', undefined, 'version');
    if (version.revision === selectedRevision) row.setAttribute('aria-current', 'true');
    const description = node('div');
    description.append(
      node(
        'h3',
        `版本 ${version.revision}${version.revision === selectedRevision ? '（正在查看）' : ''}`,
      ),
      node('p', `${time(version.createdAt)} · ${version.cycleCount} 个周期`, 'muted'),
    );
    const actions = node('div', undefined, 'actions');
    actions.append(
      button(`查看版本 ${version.revision}`, () => loadView(dataset, version.revision, true)),
      button(`下载版本 ${version.revision} JSON`, () => download(dataset, version.revision)),
    );
    row.append(description, actions);
    list.append(row);
  }
  section.append(list);
  return section;
}
function renderCycle(cycle, summary, categories, expanded) {
  const article = node('article', undefined, 'cycle');
  article.append(node('h3', time(cycle.wakeAtMs, cycle.timeZone)), node('p', cycle.id, 'muted'));
  const state =
    { active: '活动周期', 'needs-review': '待确认', closed: '已结束' }[cycle.lifecycle] ||
    (cycle.closedAtMs == null ? '未结束' : '已结束');
  article.append(
    facts([
      ['状态', state],
      ['记录时区', cycle.timeZone],
      ['入睡', time(cycle.sleepAtMs, cycle.timeZone)],
      ['主睡眠', duration(cycle.sleepDurationMs)],
      ['总睡眠（含补觉）', duration(summary?.totalSleepMs)],
      ['清醒时长', duration(summary?.awakeMs)],
      ['待确认时长', duration(summary?.unknownMs)],
      ['睡眠评分', cycle.sleepMetrics?.score == null ? '—' : String(cycle.sleepMetrics.score)],
    ]),
  );
  if (cycle.sleepMetrics?.note) article.append(node('p', `睡眠备注：${cycle.sleepMetrics.note}`));
  const segments = cycle.session?.segments ?? [];
  const details = node('details');
  details.open = expanded;
  details.append(node('summary', `活动段（${segments.length}）`));
  const list = node('ul', undefined, 'segments');
  for (const segment of segments) {
    const category = categories.get(segment.category ?? 'unclassified');
    const parent = categories.get(category?.parentId);
    const name = [parent?.name, category?.name ?? segment.category ?? '未分类']
      .filter(Boolean)
      .join(' / ');
    const item = node('li');
    const segmentSource = segment.source === 'notification' ? '通知栏' : '应用';
    const confirmation = { legacy: '旧记录', inferred: '推定', confirmed: '已确认' }[
      segment.confirmation
    ];
    item.append(
      node('h3', `${segment.seq}. ${name}`),
      node(
        'p',
        `${time(segment.startAtMs, cycle.timeZone)} → ${segment.endAtMs === 0 ? '开放段（未结束）' : time(segment.endAtMs, cycle.timeZone)} · ${segmentSource}${confirmation ? ` · ${confirmation}` : ''}`,
        'muted',
      ),
    );
    if (segment.note) item.append(node('p', segment.note));
    list.append(item);
  }
  if (segments.length) details.append(list);
  else details.append(node('p', '没有活动段记录。', 'muted'));
  article.append(details);
  return article;
}
function renderRecords(dataset) {
  const historical = selectedRevision !== null;
  const { section, heading } = panel(
    historical ? `历史版本 ${selectedRevision} · 记录` : '当前镜像 · 记录',
  );
  section.id = 'records-panel';
  section.tabIndex = -1;
  section.setAttribute(
    'aria-label',
    historical ? `历史版本 ${selectedRevision} 的记录` : '当前镜像记录',
  );
  if (dataset.hasMirror) heading.append(button('下载当前 JSON', () => download(dataset)));
  if (historical) {
    heading.append(button(`下载所选版本 JSON`, () => download(dataset, selectedRevision)));
  }
  if (viewError) section.append(node('p', `无法读取记录：${viewError}`, 'notice error'));
  else if (!dataset.hasMirror && !historical) section.append(node('p', '尚未收到镜像。', 'muted'));
  else if (record) {
    section.append(
      node(
        'p',
        `快照时间：${time(record.exportedAtMs)} · ${record.cycles.length} 个周期。${record.analysisTimeZone ? `统计时区：${record.analysisTimeZone}。` : ''}统计取自该快照，开放段不是接收端实时计时。`,
        'muted',
      ),
    );
    const categories = new Map(record.settings.categories.map((item) => [item.id, item]));
    const summaries = new Map((record.cycleSummaries ?? []).map((item) => [item.cycleId, item]));
    const list = node('div', undefined, 'record-list');
    const cycles = [...record.cycles].sort((a, b) => b.wakeAtMs - a.wakeAtMs);
    for (const [index, cycle] of cycles.entries()) {
      list.append(renderCycle(cycle, summaries.get(cycle.id), categories, index === 0));
    }
    if (!cycles.length) list.append(node('p', '镜像中没有周期记录。', 'muted'));
    section.append(list);
  } else section.append(node('p', '正在读取记录…', 'muted'));
  return section;
}
function render() {
  renderList();
  const detail = $('detail');
  detail.replaceChildren();
  const dataset = datasets.find((item) => item.id === selectedId);
  if (!dataset) return;
  const { section } = panel(dataset.name);
  section.append(
    facts([
      ['已授权手机', dataset.writer?.name ?? '没有已授权手机'],
      ['最后成功同步', dataset.lastSuccessAt == null ? '尚未同步' : time(dataset.lastSuccessAt)],
      ['记录周期', String(dataset.cycleCount)],
      ['当前版本', dataset.hasMirror ? String(dataset.revision) : '待首次同步'],
    ]),
  );
  const shortcuts = node('nav', undefined, 'shortcuts');
  shortcuts.setAttribute('aria-label', '数据集操作');
  for (const [label, target] of [
    ['记录', 'records-panel'],
    ['历史版本', 'history-panel'],
    ['配对与管理', 'settings-panel'],
  ]) {
    const link = node('a', label);
    link.href = `#${target}`;
    shortcuts.append(link);
  }
  section.append(shortcuts);
  detail.append(section, renderRecords(dataset), renderVersions(dataset), renderSettings(dataset));
  lock();
}

$('login-form').addEventListener('submit', (event) => {
  event.preventDefault();
  run(async () => {
    const password = $('password').value;
    $('password').value = '';
    await request('/admin/login', 'POST', { password });
    await refresh();
  });
});
$('create-form').addEventListener('submit', (event) => {
  event.preventDefault();
  run(async () => {
    const name = $('dataset-name').value.trim();
    if (!name) {
      notice('error', '请输入数据集名称。');
      return;
    }
    const data = await request(API, 'POST', { name });
    $('dataset-name').value = '';
    await refresh(data.id);
    notice('status', '数据集已创建。');
  });
});
$('refresh').addEventListener('click', () => run(() => refresh()));
$('logout').addEventListener('click', () =>
  run(async () => {
    await request('/admin/logout', 'POST');
    loggedOut('');
  }),
);
run(async () => {
  try {
    await refresh();
  } catch (error) {
    if (!(error instanceof SessionExpired)) {
      loggedOut('');
      throw error;
    }
  }
});
