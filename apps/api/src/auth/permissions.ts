/** Permission codes. Menus are shown and actions enabled by these codes. */
export const PERMISSIONS = {
  'inbox.read': 'View conversations and messages',
  'inbox.reply': 'Reply to customers, add notes, send AI drafts',
  'inbox.manage': 'Assign, change status, tag and merge conversations',
  'customers.read': 'View customers, their orders and history',
  'customers.write': 'Edit customer details, tags and notes',
  'kb.read': 'View the knowledge base',
  'kb.write': 'Edit the knowledge base',
  'macros.manage': 'Manage shared macros (canned replies)',
  'automation.manage': 'Manage automation rules, business hours and auto-replies',
  'ai.manage': 'Manage AI models, keys and guardrail switches',
  'reports.read': 'View AI usage, cost and AI run audit',
  'stores.manage': 'Manage stores, channels and store connections',
  'webhooks.manage': 'Manage outbound webhooks',
  'users.manage': 'Manage agents',
  'roles.manage': 'Manage roles and permissions',
  'tokens.manage': 'Manage API tokens',
  'audit.read': 'View audit log',
  'metrics.read': 'Read Prometheus metrics (for monitoring tokens)',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];
/** Stored on the super admin role: bypasses every check. */
export const WILDCARD = '*';

export const PRESET_ROLES: Array<{ code: string; name: string; description: string; permissions: string[] }> = [
  { code: 'super_admin', name: 'Super admin', description: 'Full access, including roles and permissions', permissions: [WILDCARD] },
  {
    code: 'admin',
    name: 'Admin',
    description: 'Everything except role definitions',
    permissions: ALL_PERMISSIONS.filter((p) => p !== 'roles.manage'),
  },
  {
    code: 'agent',
    name: 'Agent',
    description: 'Works the inbox: replies, notes, assignment, customer context',
    permissions: ['inbox.read', 'inbox.reply', 'inbox.manage', 'customers.read', 'customers.write', 'kb.read', 'kb.write'],
  },
  {
    code: 'readonly',
    name: 'Read only',
    description: 'Reads conversations, customers and reports',
    permissions: ['inbox.read', 'customers.read', 'kb.read', 'reports.read'],
  },
];

export function isPermission(p: string): p is Permission {
  return p in PERMISSIONS;
}
