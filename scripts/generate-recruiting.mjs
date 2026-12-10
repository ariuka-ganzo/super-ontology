// Generates the bundled recruiting sample in samples/recruiting/: clients, job orders, candidates and
// their applications, linked by relationships, for Explore's records view. The data is fictional and
// generated from a fixed seed, so the output is identical on every run.
//   node scripts/generate-recruiting.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'samples', 'recruiting');
mkdirSync(out, { recursive: true });

let seed = 20261211;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const weighted = (pairs) => {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [v, w] of pairs) if ((r -= w) <= 0) return v;
  return pairs[pairs.length - 1][0];
};
const csv = (rows) =>
  rows.map((r) => r.map((v) => (typeof v === 'string' && /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : (v ?? ''))).join(',')).join('\n') + '\n';
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const DAY = 864e5;
const START = Date.UTC(2024, 0, 1);
const DAYS = 700;

const syllables = [
  'ar',
  'bel',
  'cor',
  'dan',
  'el',
  'fen',
  'gal',
  'hol',
  'is',
  'jor',
  'kel',
  'lin',
  'mor',
  'nel',
  'or',
  'pra',
  'quin',
  'ros',
  'sel',
  'tor',
  'ul',
  'ven',
  'wil',
  'yar',
  'zen'
];
const word = (n) => {
  let w = '';
  for (let i = 0; i < n; i++) w += pick(syllables);
  return w.charAt(0).toUpperCase() + w.slice(1);
};
const cities = ['Northwick', 'Brightmoor', 'Halden Falls', 'Southport Bay', 'Redcliff', 'Eastvale', 'Kingsreach', 'Westmere', 'Copperton', 'Midfield'];
const recruiters = ['Ada Brightwell', 'Tomas Reyne', 'Mira Okafor', 'Jonah Velde', 'Priya Castell', 'Leo Marsh'];

// ------------------------------------------------------------------ clients
const industries = ['Technology', 'Finance', 'Healthcare', 'Retail', 'Manufacturing', 'Logistics'];
const clients = [['client_id', 'client_name', 'industry', 'city', 'account_manager']];
const clientList = [];
const used = new Set();
for (let i = 1; i <= 36; i++) {
  let name;
  do name = `${word(2)} ${pick(['Group', 'Labs', 'Health', 'Capital', 'Logistics', 'Systems', 'Retail', 'Works'])}`;
  while (used.has(name));
  used.add(name);
  const id = `CL${String(i).padStart(3, '0')}`;
  const industry = pick(industries);
  clients.push([id, name, industry, pick(cities), pick(recruiters)]);
  // A few clients hire far more than the rest.
  clientList.push({ id, industry, weight: i <= 5 ? 6 : i <= 12 ? 2.5 : 1 });
}

// ------------------------------------------------------------------ job orders
const roles = {
  Technology: ['Software Engineer', 'Data Analyst', 'DevOps Engineer', 'Product Manager', 'QA Engineer'],
  Finance: ['Accountant', 'Financial Analyst', 'Risk Analyst', 'Payroll Specialist'],
  Healthcare: ['Registered Nurse', 'Care Assistant', 'Lab Technician', 'Clinic Manager'],
  Retail: ['Store Manager', 'Sales Associate', 'Buyer', 'Merchandiser'],
  Manufacturing: ['Production Supervisor', 'Maintenance Technician', 'Quality Inspector', 'Machine Operator'],
  Logistics: ['Warehouse Lead', 'Dispatcher', 'Driver', 'Supply Chain Planner']
};
const departments = {
  Technology: 'Engineering',
  Finance: 'Finance',
  Healthcare: 'Clinical',
  Retail: 'Sales',
  Manufacturing: 'Operations',
  Logistics: 'Operations'
};
const salaryBase = { Technology: 72000, Finance: 61000, Healthcare: 48000, Retail: 36000, Manufacturing: 44000, Logistics: 39000 };
const jobs = [['job_order_id', 'job_title', 'client_id', 'department', 'location', 'employment_type', 'status', 'salary', 'opened_date', 'recruiter']];
const jobList = [];
const totalClientWeight = clientList.reduce((s, c) => s + c.weight, 0);
const pickClient = () => {
  let r = rand() * totalClientWeight;
  for (const c of clientList) if ((r -= c.weight) <= 0) return c;
  return clientList[0];
};
for (let i = 1; i <= 220; i++) {
  const c = pickClient();
  const title = pick(roles[c.industry]);
  const seniority = weighted([
    ['', 6],
    ['Senior ', 3],
    ['Lead ', 1]
  ]);
  const opened = START + Math.floor(rand() * (DAYS - 40)) * DAY;
  const type = weighted([
    ['Full-time', 7],
    ['Contract', 2.5],
    ['Part-time', 1]
  ]);
  const salary = Math.round((salaryBase[c.industry] * (seniority === 'Lead ' ? 1.5 : seniority === 'Senior ' ? 1.25 : 1) * (0.85 + rand() * 0.35)) / 500) * 500;
  const id = `J${String(i).padStart(4, '0')}`;
  // Popular roles draw many more applicants.
  const pull = (title.includes('Engineer') || title.includes('Analyst') ? 2.2 : 1) * (0.4 + rand() * 1.6);
  jobs.push([id, `${seniority}${title}`, c.id, departments[c.industry], pick(cities), type, 'Open', salary, iso(opened), pick(recruiters)]);
  jobList.push({ id, opened, pull, row: jobs[jobs.length - 1], hired: 0 });
}

// ------------------------------------------------------------------ candidates
const skills = [
  'Python',
  'SQL',
  'Java',
  'Nursing',
  'Accounting',
  'Sales',
  'Forklift',
  'Excel',
  'Project management',
  'Customer service',
  'Welding',
  'Logistics'
];
const sources = [
  ['LinkedIn', 4],
  ['Job board', 3.5],
  ['Referral', 1.6],
  ['Website', 2],
  ['Agency', 1]
];
// Referrals and agency candidates are hired more often.
const sourceBoost = { LinkedIn: 1, 'Job board': 0.7, Referral: 2.4, Website: 0.9, Agency: 1.5 };
const candidates = [['candidate_id', 'candidate_name', 'city', 'source', 'primary_skill', 'years_experience', 'created_date']];
const candList = [];
const usedNames = new Set();
for (let i = 1; i <= 1200; i++) {
  let name;
  do name = `${word(2)} ${word(2)}`;
  while (usedNames.has(name));
  usedNames.add(name);
  const source = weighted(sources);
  const created = START + Math.floor(Math.pow(rand(), 0.8) * DAYS) * DAY;
  const years = Math.floor(Math.pow(rand(), 1.6) * 22);
  const id = `CA${String(i).padStart(4, '0')}`;
  candidates.push([id, name, pick(cities), source, pick(skills), years, iso(created)]);
  candList.push({ id, source, created, years, activity: 0.3 + Math.pow(rand(), 2) * 4 });
}

// ------------------------------------------------------------------ applications
const applications = [['application_id', 'candidate_id', 'job_order_id', 'applied_date', 'status']];
const totalPull = jobList.reduce((s, j) => s + j.pull, 0);
const pickJob = () => {
  let r = rand() * totalPull;
  for (const j of jobList) if ((r -= j.pull) <= 0) return j;
  return jobList[0];
};
const pairs = new Set();
let n = 0;
for (const c of candList) {
  const count = Math.max(1, Math.round(c.activity * (0.6 + rand())));
  for (let k = 0; k < count; k++) {
    const j = pickJob();
    if (pairs.has(`${c.id}|${j.id}`)) continue;
    pairs.add(`${c.id}|${j.id}`);
    const applied = Math.max(j.opened, c.created) + Math.floor(rand() * 45) * DAY;
    if (applied > START + DAYS * DAY) continue;
    const p = Math.min(0.5, 0.045 * sourceBoost[c.source] * (c.years >= 5 ? 1.4 : 1));
    const status = weighted([
      ['Hired', p * 10],
      ['Offer', 0.35],
      ['Interview', 1],
      ['Screening', 1.6],
      ['Applied', 2.2],
      ['Rejected', 4.2]
    ]);
    if (status === 'Hired') j.hired++;
    applications.push([`A${String(++n).padStart(5, '0')}`, c.id, j.id, iso(applied), status]);
  }
}
// Job orders with a hire are filled; some others are on hold or closed.
for (const j of jobList)
  j.row[6] =
    j.hired > 0
      ? 'Filled'
      : weighted([
          ['Open', 6],
          ['On hold', 1.2],
          ['Closed', 1]
        ]);
applications.splice(1, applications.length - 1, ...applications.slice(1).sort((a, b) => a[3].localeCompare(b[3]) || a[0].localeCompare(b[0])));

writeFileSync(join(out, 'clients.csv'), csv(clients));
writeFileSync(join(out, 'job_orders.csv'), csv(jobs));
writeFileSync(join(out, 'candidates.csv'), csv(candidates));
writeFileSync(join(out, 'applications.csv'), csv(applications));

// ------------------------------------------------------------------ project
const col = (name, type, sourceType) => ({ name, sourceType, type });
const S = (name) => col(name, 'string', 'VARCHAR');
const D = (name) => col(name, 'date', 'DATE');
const I = (name) => col(name, 'integer', 'BIGINT');
const tables = [
  {
    id: 'candidates',
    name: 'Candidates',
    file: 'candidates.csv',
    rows: candidates,
    columns: [S('candidate_id'), S('candidate_name'), S('city'), S('source'), S('primary_skill'), I('years_experience'), D('created_date')]
  },
  {
    id: 'job_orders',
    name: 'Job orders',
    file: 'job_orders.csv',
    rows: jobs,
    columns: [
      S('job_order_id'),
      S('job_title'),
      S('client_id'),
      S('department'),
      S('location'),
      S('employment_type'),
      S('status'),
      I('salary'),
      D('opened_date'),
      S('recruiter')
    ]
  },
  {
    id: 'applications',
    name: 'Applications',
    file: 'applications.csv',
    rows: applications,
    columns: [S('application_id'), S('candidate_id'), S('job_order_id'), D('applied_date'), S('status')]
  },
  {
    id: 'clients',
    name: 'Clients',
    file: 'clients.csv',
    rows: clients,
    columns: [S('client_id'), S('client_name'), S('industry'), S('city'), S('account_manager')]
  }
].map((t) => ({ id: t.id, name: t.name, source: { path: t.file, format: 'csv' }, rowCount: t.rows.length - 1, columns: t.columns }));

const f = (table, column) => ({ kind: 'column', table, column });
let k = 0;
const dim = (field, extra = {}) => ({ id: `i${++k}`, field, role: 'dimension', ...extra });
const meas = (field, agg) => ({ id: `i${++k}`, field, role: 'measure', agg });
const spec = (s) => ({ chartType: 'auto', columns: [], rows: [], tooltip: [], filters: [], ...s });
const byStatus = meas(f('applications', 'application_id'), 'COUNT');
const bySource = meas(f('applications', 'application_id'), 'COUNT');
const project = {
  formatVersion: 6,
  name: 'Recruiting sample',
  model: {
    tables,
    relationships: [
      {
        id: 'app_candidate',
        fromTable: 'applications',
        fromColumn: 'candidate_id',
        toTable: 'candidates',
        toColumn: 'candidate_id',
        cardinality: 'many-to-one'
      },
      { id: 'app_job', fromTable: 'applications', fromColumn: 'job_order_id', toTable: 'job_orders', toColumn: 'job_order_id', cardinality: 'many-to-one' },
      { id: 'job_client', fromTable: 'job_orders', fromColumn: 'client_id', toTable: 'clients', toColumn: 'client_id', cardinality: 'many-to-one' }
    ],
    calcs: []
  },
  worksheets: [
    {
      id: 'pipeline',
      name: 'Applications by status',
      spec: spec({ chartType: 'bar', columns: [dim(f('applications', 'status'))], rows: [byStatus], sort: { itemId: byStatus.id, dir: 'desc' } })
    },
    {
      id: 'sources',
      name: 'Applications by source and status',
      spec: spec({ chartType: 'stackedBar', columns: [dim(f('candidates', 'source'))], rows: [bySource], color: dim(f('applications', 'status')) })
    },
    {
      id: 'monthly',
      name: 'Applications per month',
      spec: spec({
        chartType: 'line',
        columns: [dim(f('applications', 'applied_date'), { dateLevel: 'month' })],
        rows: [meas(f('applications', 'application_id'), 'COUNT')]
      })
    },
    {
      id: 'clients',
      name: 'Job orders by client',
      spec: spec({
        chartType: 'table',
        rows: [dim(f('clients', 'client_name')), dim(f('job_orders', 'status')), meas(f('job_orders', 'job_order_id'), 'COUNTD')]
      })
    }
  ],
  dashboards: [
    {
      id: 'recruiting',
      name: 'Recruiting overview',
      pages: [
        {
          id: 'p1',
          name: 'Page 1',
          tiles: [
            { id: 't1', kind: 'worksheet', worksheetId: 'pipeline', layout: { x: 0, y: 0, w: 6, h: 6 } },
            { id: 't2', kind: 'worksheet', worksheetId: 'sources', layout: { x: 6, y: 0, w: 6, h: 6 } },
            { id: 't3', kind: 'worksheet', worksheetId: 'monthly', layout: { x: 0, y: 6, w: 12, h: 5 } }
          ]
        }
      ]
    }
  ]
};
writeFileSync(join(out, 'recruiting.ontology'), JSON.stringify(project, null, 2) + '\n');
console.log(`clients ${clients.length - 1}, job orders ${jobs.length - 1}, candidates ${candidates.length - 1}, applications ${applications.length - 1}`);
