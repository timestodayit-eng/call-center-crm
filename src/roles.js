// রোল আর অনুমতির তালিকা। কোন রোল কী পারবে তার শুরুর মান এখানে;
// সুপার অ্যাডমিন প্যানেল থেকে রোলের মান বদলাতে পারেন, আর প্রতিটা ইউজারের জন্য আলাদা করেও চালু/বন্ধ করা যায়।

const ROLES = [
  { key: 'super_admin', label: 'সুপার অ্যাডমিন', rank: 6, panel: 'central' },
  { key: 'admin', label: 'অ্যাডমিন', rank: 5, panel: 'central' },
  { key: 'supervisor', label: 'সুপারভাইজার', rank: 4, panel: 'central' },
  { key: 'moderator', label: 'মডারেটর', rank: 3, panel: 'central' },
  { key: 'team_leader', label: 'টিম লিডার', rank: 2, panel: 'agent' },
  { key: 'agent', label: 'এজেন্ট', rank: 1, panel: 'agent' },
];
const ROLE = Object.fromEntries(ROLES.map((r) => [r.key, r]));

// phase: কোন ধাপে এই অনুমতির কাজটা চালু হবে (১ = এখনই কাজ করে)
const PERMISSIONS = [
  { group: 'ইউজার ও টিম', key: 'users.view', label: 'ইউজার ও এজেন্টের তালিকা দেখা', phase: 1 },
  { group: 'ইউজার ও টিম', key: 'users.manage', label: 'ইউজার যোগ, বদল, বন্ধ ও পাসওয়ার্ড রিসেট (নিজের চেয়ে নিচের রোলের)', phase: 1 },
  { group: 'ইউজার ও টিম', key: 'teams.manage', label: 'টিম বানানো, টিম লিডার ও সদস্য ঠিক করা', phase: 1 },
  { group: 'ইউজার ও টিম', key: 'team.view', label: 'নিজের টিমের এজেন্টদের দেখা (টিম লিডার)', phase: 1 },
  { group: 'ইউজার ও টিম', key: 'audit.view', label: 'অডিট লগ দেখা (কে কখন কী করল)', phase: 1 },
  { group: 'কল ও মিসড কল', key: 'calls.view_all', label: 'সবার কল ও মিসড কল দেখা', phase: 2 },
  { group: 'কল ও মিসড কল', key: 'calls.view_team', label: 'নিজের টিমের কল ও মিসড কল দেখা', phase: 2 },
  { group: 'কল ও মিসড কল', key: 'missed.assign', label: 'মিসড কল এজেন্টকে দেওয়া বা অন্যজনকে সরিয়ে দেওয়া', phase: 2 },
  { group: 'কল ও মিসড কল', key: 'calls.make', label: 'প্যানেল থেকে কল দেওয়া (SIP)', phase: 4 },
  { group: 'লিড সেন্টার', key: 'leads.own', label: 'নিজের লিড দেখা, নতুন লিড যোগ করা, ফলো-আপ ও রিমার্ক দেওয়া', phase: 1 },
  { group: 'লিড সেন্টার', key: 'leads.view_team', label: 'নিজের টিমের সবার লিড দেখা ও টিমের মধ্যে দায়িত্ব বদলানো', phase: 1 },
  { group: 'লিড সেন্টার', key: 'leads.view_all', label: 'সবার লিড দেখা ও যে কাউকে দায়িত্ব দেওয়া', phase: 1 },
  { group: 'লিড সেন্টার', key: 'leads.assign', label: 'কাউকে না দেওয়া লিড এজেন্টদের মধ্যে ভাগ করে দেওয়া', phase: 1 },
  { group: 'লিড সেন্টার', key: 'leads.export', label: 'লিডের তালিকা এক্সেলে নামানো', phase: 1 },
  { group: 'কাস্টমার', key: 'customers.view_all', label: 'সব কাস্টমারের প্রোফাইল দেখা', phase: 2 },
  { group: 'কাস্টমার', key: 'customers.edit', label: 'কাস্টমারের তথ্য ঠিক করা, ডুপ্লিকেট মেলানো, ব্ল্যাকলিস্ট', phase: 2 },
  { group: 'কাস্টমার', key: 'customers.full_number', label: 'কাস্টমারের পুরো ফোন নাম্বার দেখা', phase: 2 },
  { group: 'কাস্টমার', key: 'customers.export', label: 'কাস্টমার ও রিপোর্ট এক্সেলে নামানো', phase: 5 },
  { group: 'SMS ও ভয়েস', key: 'sms.request', label: 'কাস্টমারকে SMS পাঠানোর রিকোয়েস্ট করা', phase: 3 },
  { group: 'SMS ও ভয়েস', key: 'sms.approve', label: 'SMS রিকোয়েস্ট অনুমোদন বা বাতিল করা', phase: 3 },
  { group: 'SMS ও ভয়েস', key: 'sms.send', label: 'অনুমোদন ছাড়াই সরাসরি SMS পাঠানো', phase: 3 },
  { group: 'SMS ও ভয়েস', key: 'sms.templates', label: 'SMS টেমপ্লেট ঠিক করা', phase: 3 },
  { group: 'SMS ও ভয়েস', key: 'voice.send', label: 'API দিয়ে ভয়েস কল পাঠানো', phase: 5 },
  { group: 'রিপোর্ট', key: 'reports.view', label: 'রিপোর্ট ও লাইভ ড্যাশবোর্ড দেখা', phase: 5 },
  { group: 'রিপোর্ট', key: 'qa.review', label: 'কলের মান যাচাই করে নম্বর দেওয়া', phase: 5 },
];
const PERM_KEYS = new Set(PERMISSIONS.map((p) => p.key));

// প্রতিটা রোলের শুরুর অনুমতি। সুপার অ্যাডমিন সবসময় সবকিছু পারেন, তাই তাঁর তালিকা লাগে না।
const DEFAULTS = {
  admin: [
    'users.view', 'users.manage', 'teams.manage', 'team.view', 'audit.view',
    'calls.view_all', 'calls.view_team', 'missed.assign', 'calls.make',
    'leads.own', 'leads.view_team', 'leads.view_all', 'leads.assign', 'leads.export',
    'customers.view_all', 'customers.edit', 'customers.full_number', 'customers.export',
    'sms.request', 'sms.approve', 'sms.send', 'sms.templates', 'voice.send', 'reports.view', 'qa.review',
  ],
  supervisor: [
    'users.view', 'team.view', 'calls.view_all', 'calls.view_team', 'missed.assign', 'calls.make',
    'leads.own', 'leads.view_team', 'leads.view_all', 'leads.assign',
    'customers.view_all', 'customers.full_number', 'sms.request', 'sms.approve', 'reports.view', 'qa.review',
  ],
  moderator: ['users.view', 'leads.own', 'leads.view_all', 'customers.view_all', 'customers.edit', 'customers.full_number', 'sms.request', 'sms.approve', 'sms.templates'],
  team_leader: ['team.view', 'leads.own', 'leads.view_team', 'calls.view_team', 'missed.assign', 'calls.make', 'customers.full_number', 'sms.request'],
  agent: ['leads.own', 'calls.make', 'customers.full_number', 'sms.request'],
};

function roleLabel(key) {
  return ROLE[key] ? ROLE[key].label : key;
}

function rank(roleKey) {
  return ROLE[roleKey] ? ROLE[roleKey].rank : 0;
}

module.exports = { ROLES, ROLE, PERMISSIONS, PERM_KEYS, DEFAULTS, roleLabel, rank };
