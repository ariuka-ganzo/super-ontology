// Generates the bundled workforce sample in samples/workforce/: stores, job posts, candidates and their
// applications, active and exited employees, and weekly worked hours, for Explore's records view and
// its HR measures. The data is fictional and generated from a fixed seed, so every run is identical.
//
// It is simulated week by week over 2024 and 2025: people leave (more often early in their tenure, at
// two difficult stores, when part-time, and when hired through a job board), each exit opens a job post,
// posts are filled after a time that depends on the store and the role, and the hire starts a week or
// two later. Hours often fall in the weeks before someone resigns.
//   node scripts/generate-workforce.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'samples', 'workforce');
mkdirSync(out, { recursive: true });

let seed = 20261220;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const between = (a, b) => a + Math.floor(rand() * (b - a + 1));
const weighted = (pairs) => {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [v, w] of pairs) if ((r -= w) <= 0) return v;
  return pairs[pairs.length - 1][0];
};
const csv = (rows) =>
  rows.map((r) => r.map((v) => (typeof v === 'string' && /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : (v ?? ''))).join(',')).join('\n') + '\n';
const DAY = 864e5;
const iso = (ms) => (ms === null || ms === undefined ? '' : new Date(ms).toISOString().slice(0, 10));
const START = Date.UTC(2024, 0, 1); // a Monday
const WEEKS = 104;
const END = START + WEEKS * 7 * DAY - DAY; // Sunday 2025-12-28
const weekOf = (ms) => Math.floor((ms - START) / (7 * DAY));

// ------------------------------------------------------------------ names
const first = [
  'Ava',
  'Ben',
  'Cara',
  'Dev',
  'Eli',
  'Fay',
  'Gus',
  'Hana',
  'Ivo',
  'Jade',
  'Kai',
  'Lena',
  'Milo',
  'Nia',
  'Omar',
  'Pia',
  'Quinn',
  'Rui',
  'Sana',
  'Tom',
  'Uma',
  'Vik',
  'Wren',
  'Yara',
  'Zed',
  'Ari',
  'Bea',
  'Cole',
  'Dina',
  'Ezra',
  'Finn',
  'Gia',
  'Hugo',
  'Isla',
  'Jon',
  'Kira',
  'Leo',
  'Mara',
  'Noel',
  'Orla'
];
const lastA = [
  'Ash',
  'Brook',
  'Clay',
  'Dale',
  'Elm',
  'Fair',
  'Glen',
  'Hart',
  'Iron',
  'Kent',
  'Lake',
  'Marsh',
  'North',
  'Oak',
  'Park',
  'Reed',
  'Stone',
  'Thorn',
  'Vale',
  'West'
];
const lastB = ['ford', 'well', 'by', 'ton', 'wood', 'field', 'more', 'ley', 'worth', 'ridge'];
const person = () => `${pick(first)} ${pick(lastA)}${pick(lastB)}`;
let emailN = 0;
const emailOf = (name) => `${name.toLowerCase().replace(/[^a-z]+/g, '.')}${++emailN}@example.com`;

// ------------------------------------------------------------------ stores
const regions = [
  ['North', ['Aldmoor', 'Brackwell', 'Corrin']],
  ['South', ['Dunmere', 'Eastholt', 'Fallow Bay']],
  ['East', ['Greystone', 'Hollin', 'Ivybridge']],
  ['West', ['Juniper', 'Kestrel Point', 'Lowmarsh']]
];
const stores = [];
for (let i = 1; i <= 24; i++) {
  const [region, cities] = regions[(i - 1) % 4];
  const city = cities[Math.floor((i - 1) / 4) % 3];
  const format = weighted([
    ['Supermarket', 5],
    ['Express', 3],
    ['Superstore', 2]
  ]);
  stores.push({
    id: `S${String(i).padStart(2, '0')}`,
    name: `${city} ${format}`,
    region,
    city,
    format,
    manager: person(),
    opened: Date.UTC(between(2006, 2019), between(0, 11), between(1, 28)),
    // How hard the store is to work at (exit hazard) and to hire for (time to fill).
    hazard: 0.7 + rand() * 0.7,
    slow: 0.8 + rand() * 0.5,
    size: format === 'Superstore' ? 34 : format === 'Supermarket' ? 24 : 12
  });
}
// Two difficult stores, and one where it changes: Store 7 gets a new manager in February 2025.
stores[6].hazard = 1.5;
stores[14].hazard = 2.1;
stores[14].slow = 1.5;
stores[2].hazard = 0.45;
const S07_CHANGE = weekOf(Date.UTC(2025, 1, 3));
const s07Before = stores[6].manager;
const s07After = person();
const hazardAt = (store, week) => (store === stores[6] && week >= S07_CHANGE ? 1.9 : store.hazard);
const managerAt = (store, week) => (store === stores[6] ? (week >= S07_CHANGE ? s07After : s07Before) : store.manager);

// ------------------------------------------------------------------ roles
const roles = [
  { title: 'Store Associate', dept: 'Grocery', share: 30, hours: [20, 38], rate: 12.4 },
  { title: 'Cashier', dept: 'Front End', share: 22, hours: [16, 30], rate: 12.1 },
  { title: 'Deli Assistant', dept: 'Fresh', share: 12, hours: [24, 38], rate: 12.8 },
  { title: 'Night Shift Associate', dept: 'Night', share: 14, hours: [30, 38], rate: 13.9, slow: 1.6 },
  { title: 'Shift Lead', dept: 'Management', share: 8, hours: [38, 38], rate: 15.6, slow: 1.4 },
  { title: 'Assistant Manager', dept: 'Management', share: 3, hours: [40, 40], rate: 19.5, slow: 1.9 }
];
const roleFor = (title) => roles.find((r) => r.title === title);
const pickRole = () => weighted(roles.map((r) => [r, r.share]));
const contractFor = (role) => {
  const [lo, hi] = role.hours;
  if (lo === hi) return [lo, 'Full-time'];
  const full = rand() < 0.45;
  return full ? [hi, 'Full-time'] : [lo + 2 * Math.floor((rand() * (hi - lo - 4)) / 2), 'Part-time'];
};

const sources = [
  ['Job board', 44],
  ['Careers site', 22],
  ['Referral', 12],
  ['Agency', 10],
  ['Social', 12]
];
const sourceRisk = { 'Job board': 1.35, 'Careers site': 0.9, Referral: 0.5, Agency: 1.15, Social: 1.05, '': 0.75 };
const recruiters = ['Priya Castell', 'Tomas Reyne', 'Ada Brightwell', 'Jonah Pell'];

/** Weekly chance of leaving. */
function hazard(e, week) {
  const tenureWeeks = (START + week * 7 * DAY - e.hire) / (7 * DAY);
  const early = tenureWeeks < 13 ? 3.2 : tenureWeeks < 26 ? 1.6 : tenureWeeks > 260 ? 0.55 : 1;
  const part = e.type === 'Part-time' ? 1.3 : 1;
  const lead = e.role.dept === 'Management' ? 0.6 : 1;
  return 0.0058 * early * part * lead * hazardAt(e.store, week) * sourceRisk[e.source];
}

const reasonsVoluntary = [
  ['Better pay elsewhere', 30],
  ['Schedule or hours', 22],
  ['Relocation', 10],
  ['Career change', 14],
  ['Study', 10],
  ['Manager or team', 14]
];
const reasonsInvoluntary = [
  ['Attendance', 40],
  ['Performance', 30],
  ['End of contract', 22],
  ['Misconduct', 8]
];

// ------------------------------------------------------------------ simulation
const employees = [];
const posts = [];
const candidates = [];
const applications = [];
const hours = [];
let empN = 0;
let postN = 0;
let candN = 0;
let appN = 0;

function newCandidate(created, source) {
  const name = person();
  const c = { id: `C${String(++candN).padStart(5, '0')}`, name, email: emailOf(name), city: pick(pick(regions)[1]), source, created, hired: false };
  candidates.push(c);
  return c;
}

/** Decides when someone leaves (week index, or null if still employed at the end), walking their weekly chance forward. */
function exitWeek(e, fromWeek) {
  for (let w = Math.max(0, fromWeek); w < WEEKS; w++) if (rand() < hazard(e, w)) return w;
  return null;
}

function hire(store, role, hireDate, candidate, contract) {
  const [ch, type] = contract ?? contractFor(role);
  const e = {
    id: `E${String(++empN).padStart(4, '0')}`,
    candidate: candidate?.id ?? '',
    name: candidate?.name ?? person(),
    store,
    role,
    type,
    contracted: ch,
    hire: hireDate,
    rate: Math.round((role.rate + rand() * 1.6 + (store.format === 'Superstore' ? 0.4 : 0)) * 100) / 100,
    source: candidate?.source ?? '',
    exit: null,
    exitType: '',
    reason: ''
  };
  const w = exitWeek(e, Math.max(0, weekOf(hireDate)));
  const exit = w === null ? null : Math.max(hireDate + 7 * DAY, START + w * 7 * DAY + between(0, 6) * DAY);
  if (exit !== null && exit <= END) {
    e.exit = exit;
    const voluntary = rand() < (store.hazard > 1.4 ? 0.82 : 0.74);
    e.exitType = voluntary ? 'Voluntary' : 'Involuntary';
    e.reason = voluntary
      ? weighted(reasonsVoluntary.map(([r, wt]) => [r, r === 'Manager or team' || r === 'Schedule or hours' ? wt * (hazardAt(store, w) > 1.4 ? 2.5 : 1) : wt]))
      : weighted(reasonsInvoluntary);
    // A falling-hours signal before most resignations.
    e.fade = voluntary && rand() < 0.7 ? between(4, 8) : 0;
  }
  e.manager = managerAt(store, e.exit ? weekOf(e.exit) : WEEKS - 1);
  if (candidate) candidate.hired = true;
  employees.push(e);
  return e;
}

// People already working on 1 January 2024.
for (const s of stores)
  for (let i = 0; i < s.size; i++) {
    const role = i === 0 ? roleFor('Assistant Manager') : i < 3 ? roleFor('Shift Lead') : pickRole();
    const years = Math.min(9, -Math.log(1 - rand()) * 2.4);
    hire(s, role, START - Math.round(years * 365 + between(1, 30)) * DAY, null);
  }

const pool = []; // earlier applicants who were not hired, who sometimes apply again
function openPost(store, role, posted, reason, contract) {
  const [ch, type] = contract ?? contractFor(role);
  const p = {
    id: `JP${String(++postN).padStart(4, '0')}`,
    title: role.title,
    store,
    role,
    type,
    contracted: ch,
    posted,
    reason,
    recruiter: pick(recruiters),
    filled: null,
    status: 'Open'
  };
  posts.push(p);
  const days = Math.round((12 + rand() * 22) * store.slow * (role.slow ?? 1));
  const cancelled = rand() < 0.06;
  const fill = posted + days * DAY;
  if (cancelled) p.status = 'Closed';
  else if (fill <= END) {
    p.status = 'Filled';
    p.filled = fill;
  }
  // Applicants, spread from posting to filling (or to today while open).
  const until = Math.min(p.filled ?? END, END);
  const n = between(6, 26);
  const apps = [];
  for (let i = 0; i < n; i++) {
    const applied = posted + Math.floor(rand() * Math.max(1, (until - posted) / DAY)) * DAY;
    const again = pool.length > 20 && rand() < 0.22 ? pool[Math.floor(rand() * pool.length)] : null;
    const c = again && !again.hired ? again : newCandidate(applied, weighted(sources));
    const a = { id: `A${String(++appN).padStart(5, '0')}`, candidate: c, post: p, applied, status: 'Applied' };
    apps.push(a);
    applications.push(a);
  }
  if (p.status === 'Filled') {
    // Referrals are more likely to be chosen.
    const open = apps.filter((a) => !a.candidate.hired);
    if (!open.length) {
      const a = { id: `A${String(++appN).padStart(5, '0')}`, candidate: newCandidate(posted, weighted(sources)), post: p, applied: posted, status: 'Applied' };
      apps.push(a);
      applications.push(a);
      open.push(a);
    }
    const chosen = weighted(open.map((a) => [a, a.candidate.source === 'Referral' ? 2.2 : 1]));
    chosen.candidate.hired = true;
    for (const a of apps)
      a.status =
        a === chosen
          ? 'Hired'
          : weighted([
              ['Rejected', 62],
              ['Withdrawn', 16],
              ['Offer declined', 6],
              ['Interview', 4],
              ['Screening', 6],
              ['Applied', 6]
            ]);
    p.hire = { candidate: chosen.candidate, start: p.filled + between(7, 14) * DAY };
  } else {
    for (const a of apps)
      a.status =
        p.status === 'Closed'
          ? weighted([
              ['Rejected', 70],
              ['Withdrawn', 30]
            ])
          : weighted([
              ['Applied', 34],
              ['Screening', 26],
              ['Interview', 18],
              ['Offer', 4],
              ['Rejected', 14],
              ['Withdrawn', 4]
            ]);
  }
  for (const a of apps) if (a.status !== 'Hired') pool.push(a.candidate);
  return p;
}

// Week by week: replacements for each exit, some growth, and hires starting.
const starts = new Map(); // week -> posts whose hire starts that week
const queueStart = (p) => {
  if (!p.hire || p.hire.start > END) return;
  const w = weekOf(p.hire.start);
  starts.set(w, [...(starts.get(w) ?? []), p]);
};
for (let w = 0; w < WEEKS; w++) {
  const weekStart = START + w * 7 * DAY;
  for (const p of starts.get(w) ?? []) hire(p.store, p.role, p.hire.start, p.hire.candidate, [p.contracted, p.type]);
  for (const e of employees.filter((x) => x.exit !== null && weekOf(x.exit) === w))
    if (rand() < 0.93) queueStart(openPost(e.store, e.role, e.exit + between(0, 9) * DAY, 'Replacement'));
  if (rand() < 0.45) {
    const s = pick(stores);
    queueStart(openPost(s, pickRole(), weekStart + between(0, 6) * DAY, 'Growth'));
  }
}

// Weekly hours for everyone employed in each week.
for (const e of employees) {
  const from = Math.max(0, weekOf(e.hire) + (e.hire < START ? 0 : 1));
  const to = e.exit === null ? WEEKS - 1 : Math.min(WEEKS - 1, weekOf(e.exit) - 1);
  for (let w = from; w <= to; w++) {
    const date = START + w * 7 * DAY;
    if (rand() < 0.035) continue; // leave, sickness
    let f = 0.86 + rand() * 0.24;
    if (e.type === 'Full-time' && rand() < 0.18) f += 0.08 + rand() * 0.18; // overtime
    const m = new Date(date).getUTCMonth();
    if (m === 11) f += 0.06; // December
    if (e.fade && e.exit !== null) {
      const left = weekOf(e.exit) - w;
      if (left <= e.fade) f *= 0.45 + (0.55 * left) / (e.fade + 1);
    }
    hours.push([e.id, e.store.id, iso(date), Math.max(2, Math.round(e.contracted * f * 2) / 2)]);
  }
}

// ------------------------------------------------------------------ write
const active = employees.filter((e) => e.exit === null);
const exited = employees.filter((e) => e.exit !== null);
const empRow = (e) => [e.id, e.candidate, e.name, e.store.id, e.role.title, e.role.dept, e.type, e.contracted, e.manager, iso(e.hire), e.rate];
const files = {
  'stores.csv': [
    ['store_id', 'store_name', 'region', 'city', 'format', 'store_manager', 'opened_date'],
    ...stores.map((s) => [s.id, s.name, s.region, s.city, s.format, managerAt(s, WEEKS - 1), iso(s.opened)])
  ],
  'job_posts.csv': [
    [
      'job_post_id',
      'job_title',
      'store_id',
      'department',
      'employment_type',
      'contracted_hours',
      'reason',
      'status',
      'posted_date',
      'filled_date',
      'recruiter'
    ],
    ...posts
      .filter((p) => p.posted <= END)
      .map((p) => [p.id, p.title, p.store.id, p.role.dept, p.type, p.contracted, p.reason, p.status, iso(p.posted), iso(p.filled), p.recruiter])
  ],
  'candidates.csv': [
    ['candidate_id', 'candidate_name', 'email', 'city', 'source', 'created_date'],
    ...candidates.filter((c) => c.created <= END).map((c) => [c.id, c.name, c.email, c.city, c.source, iso(c.created)])
  ],
  'applications.csv': [
    ['application_id', 'candidate_id', 'job_post_id', 'applied_date', 'status'],
    ...applications.filter((a) => a.applied <= END && a.post.posted <= END).map((a) => [a.id, a.candidate.id, a.post.id, iso(a.applied), a.status])
  ],
  'employees_active.csv': [
    [
      'employee_id',
      'candidate_id',
      'employee_name',
      'store_id',
      'job_title',
      'department',
      'employment_type',
      'contracted_hours',
      'manager',
      'hire_date',
      'hourly_rate'
    ],
    ...active.map(empRow)
  ],
  'employees_exited.csv': [
    [
      'employee_id',
      'candidate_id',
      'employee_name',
      'store_id',
      'job_title',
      'department',
      'employment_type',
      'contracted_hours',
      'manager',
      'hire_date',
      'hourly_rate',
      'exit_date',
      'exit_type',
      'exit_reason'
    ],
    ...exited.map((e) => [...empRow(e), iso(e.exit), e.exitType, e.reason])
  ],
  'weekly_hours.csv': [['employee_id', 'store_id', 'week_start', 'hours_worked'], ...hours]
};
for (const [name, rows] of Object.entries(files)) writeFileSync(join(out, name), csv(rows));

// ------------------------------------------------------------------ project
const col = (name, type, sourceType) => ({ name, sourceType, type });
const S = (name) => col(name, 'string', 'VARCHAR');
const D = (name) => col(name, 'date', 'DATE');
const I = (name) => col(name, 'integer', 'BIGINT');
const N = (name) => col(name, 'number', 'DOUBLE');
const empCols = [
  S('employee_id'),
  S('candidate_id'),
  S('employee_name'),
  S('store_id'),
  S('job_title'),
  S('department'),
  S('employment_type'),
  I('contracted_hours'),
  S('manager'),
  D('hire_date'),
  N('hourly_rate')
];
const exitCols = [D('exit_date'), S('exit_type'), S('exit_reason')];
const count = (file) => files[file].length - 1;
const tables = [
  {
    id: 'stores',
    name: 'Stores',
    file: 'stores.csv',
    columns: [S('store_id'), S('store_name'), S('region'), S('city'), S('format'), S('store_manager'), D('opened_date')]
  },
  {
    id: 'job_posts',
    name: 'Job posts',
    file: 'job_posts.csv',
    columns: [
      S('job_post_id'),
      S('job_title'),
      S('store_id'),
      S('department'),
      S('employment_type'),
      I('contracted_hours'),
      S('reason'),
      S('status'),
      D('posted_date'),
      D('filled_date'),
      S('recruiter')
    ]
  },
  {
    id: 'candidates',
    name: 'Candidates',
    file: 'candidates.csv',
    columns: [S('candidate_id'), S('candidate_name'), S('email'), S('city'), S('source'), D('created_date')]
  },
  {
    id: 'applications',
    name: 'Applications',
    file: 'applications.csv',
    columns: [S('application_id'), S('candidate_id'), S('job_post_id'), D('applied_date'), S('status')]
  },
  // Exited employees are imported first and appended to the active ones, so each person is one record.
  { id: 'employees_exited', name: 'Exited employees', file: 'employees_exited.csv', columns: [...empCols, ...exitCols] },
  {
    id: 'employees',
    name: 'Employees',
    file: 'employees_active.csv',
    columns: [...empCols, ...exitCols],
    rowCount: active.length + exited.length,
    steps: [{ id: 'append_exited', kind: 'append', tableId: 'employees_exited' }]
  },
  { id: 'weekly_hours', name: 'Weekly hours', file: 'weekly_hours.csv', columns: [S('employee_id'), S('store_id'), D('week_start'), N('hours_worked')] }
].map((t) => ({
  id: t.id,
  name: t.name,
  source: { path: t.file, format: 'csv' },
  columns: t.columns,
  rowCount: t.rowCount ?? count(t.file),
  ...(t.steps ? { steps: t.steps } : {})
}));

const f = (table, column) => ({ kind: 'column', table, column });
let k = 0;
const dim = (field, extra = {}) => ({ id: `i${++k}`, field, role: 'dimension', ...extra });
const meas = (field, agg) => ({ id: `i${++k}`, field, role: 'measure', agg });
const spec = (s) => ({ chartType: 'auto', columns: [], rows: [], tooltip: [], filters: [], ...s });
const rel = (id, fromTable, fromColumn, toTable, toColumn, cardinality = 'many-to-one') => ({ id, fromTable, fromColumn, toTable, toColumn, cardinality });
const exitsByReason = meas(f('employees', 'employee_id'), 'COUNTD');
const project = {
  formatVersion: 6,
  name: 'Workforce sample',
  model: {
    tables,
    relationships: [
      rel('app_candidate', 'applications', 'candidate_id', 'candidates', 'candidate_id'),
      rel('app_post', 'applications', 'job_post_id', 'job_posts', 'job_post_id'),
      rel('post_store', 'job_posts', 'store_id', 'stores', 'store_id'),
      rel('emp_store', 'employees', 'store_id', 'stores', 'store_id'),
      rel('emp_candidate', 'employees', 'candidate_id', 'candidates', 'candidate_id', 'one-to-one'),
      rel('hours_emp', 'weekly_hours', 'employee_id', 'employees', 'employee_id'),
      rel('hours_store', 'weekly_hours', 'store_id', 'stores', 'store_id')
    ],
    calcs: []
  },
  worksheets: [
    {
      id: 'exits',
      name: 'Exits by reason',
      spec: spec({
        chartType: 'bar',
        columns: [dim(f('employees', 'exit_reason'))],
        rows: [exitsByReason],
        filters: [{ id: 'f1', kind: 'values', field: f('employees', 'exit_reason'), values: [null], exclude: true }],
        sort: { itemId: exitsByReason.id, dir: 'desc' }
      })
    },
    {
      id: 'hours',
      name: 'Hours worked per week',
      spec: spec({
        chartType: 'line',
        columns: [dim(f('weekly_hours', 'week_start'), { dateLevel: 'week' })],
        rows: [meas(f('weekly_hours', 'hours_worked'), 'SUM')]
      })
    },
    {
      id: 'headcount',
      name: 'Employees by store',
      spec: spec({
        chartType: 'stackedBar',
        columns: [dim(f('stores', 'store_name'))],
        rows: [meas(f('employees', 'employee_id'), 'COUNTD')],
        color: dim(f('employees', 'exit_type'))
      })
    },
    {
      id: 'posts',
      name: 'Job posts by status',
      spec: spec({ chartType: 'bar', columns: [dim(f('job_posts', 'status'))], rows: [meas(f('job_posts', 'job_post_id'), 'COUNTD')] })
    }
  ],
  dashboards: [
    {
      id: 'workforce',
      name: 'Workforce overview',
      pages: [
        {
          id: 'p1',
          name: 'Page 1',
          tiles: [
            { id: 't1', kind: 'worksheet', worksheetId: 'exits', layout: { x: 0, y: 0, w: 6, h: 6 } },
            { id: 't2', kind: 'worksheet', worksheetId: 'posts', layout: { x: 6, y: 0, w: 6, h: 6 } },
            { id: 't3', kind: 'worksheet', worksheetId: 'hours', layout: { x: 0, y: 6, w: 12, h: 5 } }
          ]
        }
      ]
    }
  ]
};
writeFileSync(join(out, 'workforce.ontology'), JSON.stringify(project, null, 2) + '\n');
console.log(
  `stores ${stores.length}, posts ${count('job_posts.csv')}, candidates ${count('candidates.csv')}, applications ${count('applications.csv')}, ` +
    `active ${active.length}, exited ${exited.length}, weekly hours ${hours.length}`
);
