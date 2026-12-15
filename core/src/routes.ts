import routes from './routes.json';

/** Every screen and its URL. scripts/sync-routes.mjs generates each app's page files from routes.json. */
export const ROUTES = routes as readonly { path: string; screen: string }[];

// Static-export friendly links (trailing slash, IDs in the query string).
export const paths = {
  home: () => '/',
  login: () => '/login/',
  /** Sandbox copy only: "Try Bowron free" */
  tryFree: () => '/try/',
  sites: (type?: 'JOB' | 'YARD') => (type ? `/sites/?type=${type}` : '/sites/'),
  site: (id: string) => `/sites/view/?id=${encodeURIComponent(id)}`,
  siteEdit: (id: string) => `/sites/edit/?id=${encodeURIComponent(id)}`,
  siteNew: (type: 'JOB' | 'YARD') => `/sites/edit/?type=${type}`,
  siteInventory: (id: string) => `/sites/inventory/?id=${encodeURIComponent(id)}`,
  orders: (siteId?: string) => (siteId ? `/orders/?siteId=${encodeURIComponent(siteId)}` : '/orders/'),
  order: (id: string) => `/orders/view/?id=${encodeURIComponent(id)}`,
  /** Start a new order list (Order lists picks the job, or asks which one). */
  /** Order lists, starting a new one straight away (for this job, when given) */
  orderNew: (siteId?: string) => (siteId ? `/orders/?siteId=${encodeURIComponent(siteId)}&new=1` : '/orders/?new=1'),
  contacts: () => '/contacts/',
  contactEdit: (id: string) => `/contacts/edit/?id=${encodeURIComponent(id)}`,
  contactNew: () => '/contacts/edit/',
  companies: () => '/admin/companies/',
  companyEdit: (id: string) => `/admin/companies/edit/?id=${encodeURIComponent(id)}`,
  companyNew: () => '/admin/companies/edit/',
  users: () => '/admin/users/',
  userInvite: () => '/admin/users/invite/',
  userEdit: (id: string) => `/admin/users/edit/?id=${encodeURIComponent(id)}`,
  platform: () => '/platform/',
  yard: () => '/yard/',
  yardStockChecks: () => '/yard/stock-check/',
  yardStockCheck: (orderId: string) => `/yard/stock-check/order/?id=${encodeURIComponent(orderId)}`,
  yardIncoming: () => '/yard/incoming/',
  yardReceive: (q?: string) => (q ? `/yard/receive/?q=${encodeURIComponent(q)}` : '/yard/receive/'),
  yardReceipt: (id: string) => `/yard/receipts/view/?id=${encodeURIComponent(id)}`,
  yardInventory: () => '/yard/inventory/',
  procurement: () => '/procurement/',
  procurementOrder: (orderId: string) => `/procurement/order/?id=${encodeURIComponent(orderId)}`,
  bols: (siteId?: string) => (siteId ? `/bols/?siteId=${encodeURIComponent(siteId)}` : '/bols/'),
  bol: (id: string) => `/bols/view/?id=${encodeURIComponent(id)}`,
  bolNew: (date?: string) => (date ? `/bols/edit/?date=${encodeURIComponent(date)}` : '/bols/edit/'),
  bolEdit: (id: string) => `/bols/edit/?id=${encodeURIComponent(id)}`,
  bolReceive: (id?: string, stopId?: string) =>
    id ? `/bols/receive/?id=${encodeURIComponent(id)}${stopId ? `&stopId=${encodeURIComponent(stopId)}` : ''}` : '/bols/receive/',
  bolReceipt: (id: string) => `/bols/receipts/view/?id=${encodeURIComponent(id)}`,
  returnNew: (siteId: string) => `/returns/new/?siteId=${encodeURIComponent(siteId)}`,
  locations: () => '/locations/',
  locationNew: () => '/locations/edit/',
  locationEdit: (id: string) => `/locations/edit/?id=${encodeURIComponent(id)}`,
  recycleBin: () => '/admin/deleted/',
  schedule: (week?: string) => (week ? `/schedule/?week=${encodeURIComponent(week)}` : '/schedule/'),
  siteRentals: (id: string) => `/sites/rentals/?id=${encodeURIComponent(id)}`,
  siteQc: (id: string) => `/sites/qc/?id=${encodeURIComponent(id)}`,
  siteSubcontracts: (id: string) => `/sites/subcontracts/?id=${encodeURIComponent(id)}`,
  equipment: (siteId?: string) => (siteId ? `/equipment/?siteId=${encodeURIComponent(siteId)}` : '/equipment/'),
  equipmentView: (id: string) => `/equipment/view/?id=${encodeURIComponent(id)}`,
  equipmentNew: () => '/equipment/edit/',
  equipmentEdit: (id: string) => `/equipment/edit/?id=${encodeURIComponent(id)}`,
  equipmentImport: () => '/equipment/import/',
  compliance: () => '/compliance/',
  pos: () => '/purchase-orders/',
  po: (id: string) => `/purchase-orders/view/?id=${encodeURIComponent(id)}`,
  poNew: () => '/purchase-orders/edit/',
  poEdit: (id: string) => `/purchase-orders/edit/?id=${encodeURIComponent(id)}`,
  emails: () => '/emails/',
  emailTemplates: () => '/admin/email-templates/',
  scan: () => '/scan/',
  aiAdmin: () => '/admin/ai/',
  securityAdmin: () => '/admin/security/',
  assistantAdmin: () => '/admin/assistant/',
  insights: () => '/admin/insights/',
  filingAdmin: () => '/admin/filing/',
  trailers: () => '/trailers/',
  jobMaterials: (siteId?: string) => (siteId ? `/yard/by-job/?siteId=${encodeURIComponent(siteId)}` : '/yard/by-job/'),
  equipmentPlanning: () => '/equipment/planning/',
  loadBoard: () => '/load-board/',
  optimizer: () => '/loads/optimize/',
  shipVia: () => '/purchase-orders/carriers/',
  /** Order & invoice repository: company-wide, or one job (siteId); optionally opened on an invoice state or a search (q, e.g. a PO number) */
  repository: (f: { siteId?: string; invoiceState?: string; q?: string } = {}) => {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
    return `/repository/${q ? `?${q}` : ''}`;
  },
  /** PM view of a job: "Job costs & materials" */
  jobCosts: (siteId: string) => `/sites/costs/?id=${encodeURIComponent(siteId)}`,
  /** Jobs I'm the project manager of */
  myJobs: () => '/my-jobs/',
  accessAdmin: () => '/admin/access/',
  myMenu: () => '/account/menu/',
  /** "My voice words": what voice has learned about how this person talks */
  voiceWords: () => '/account/voice-words/',
  notifications: () => '/notifications/',
  billing: () => '/account/billing/',
  platformErrors: () => '/platform/errors/',
  welcome: () => '/welcome/',
  pricing: () => '/pricing/',
  privacy: () => '/legal/privacy/',
  terms: () => '/legal/terms/',
  search: (q?: string) => (q ? `/search/?q=${encodeURIComponent(q)}` : '/search/'),
  activity: () => '/activity/',
  health: () => '/admin/health/',
  reports: () => '/reports/',
  reportBuilder: () => '/reports/builder/',
  appearance: () => '/admin/appearance/',
  meetings: (siteId?: string) => (siteId ? `/meetings/?siteId=${encodeURIComponent(siteId)}` : '/meetings/'),
  meeting: (id: string) => `/meetings/run/?id=${encodeURIComponent(id)}`,
  actionItems: () => '/actions/',
  meetingTemplates: () => '/admin/meeting-templates/',
  loadBuilder: (f: { locationId?: string; siteId?: string } = {}) => {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
    return `/loads/${q ? `?${q}` : ''}`;
  },
  importsAdmin: () => '/admin/imports/',
  exportMappings: () => '/admin/export-mappings/',
  dataExport: () => '/admin/data-export/',
  ap: () => '/ap/',
  apInvoice: (id: string) => `/ap/view/?id=${encodeURIComponent(id)}`,
  payRuns: () => '/ap/pay-runs/',
  accountingSettings: (companyId?: string) => (companyId ? `/admin/accounting/?companyId=${encodeURIComponent(companyId)}` : '/admin/accounting/'),
  accountingExports: () => '/accounting/exports/',
  customers: () => '/customers/',
  ar: () => '/ar/',
  arNew: () => '/ar/edit/',
  arEdit: (id: string) => `/ar/edit/?id=${encodeURIComponent(id)}`,
  arInvoice: (id: string) => `/ar/view/?id=${encodeURIComponent(id)}`,
  account: () => '/account/',
  /** Phone menu of places (the More tab); Account & settings is a row on it. */
  more: () => '/more/',
};

const KNOWN = new Set(ROUTES.map((r) => r.path));
/** True for a screen the app has (with or without the trailing slash). Anything else is "page not found". */
export function isKnownRoute(pathname: string): boolean {
  // Apps that load files directly may report /login/index.html or /login.html for /login/.
  const clean = pathname.replace(/(\/index)?\.html$/, '');
  const p = clean.length > 1 ? clean.replace(/\/+$/, '') : clean;
  return KNOWN.has(p || '/');
}
