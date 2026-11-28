/**
 * Default permission catalog for the Sales Tracking & CRM module. Seeded into
 * `crm_permissions_catalog` on boot (idempotent). Each entry is a `resource`
 * with its available `actions`; roles hold `{resource, actions[]}` rules, and
 * controllers gate routes with @RequirePermission({resource, action}).
 *
 * Data scope: a user WITHOUT `team:view_all` only sees their own leads, tasks,
 * activities and sales plus those of the people who report to them. With
 * `team:view_all` (or an Institute Admin) they see the whole institute.
 *
 * Typical roles (created by the Institute Admin, not seeded):
 *  - Salesperson:   leads (read, create, update, convert), contacts, customers (read, create),
 *                   activities, tasks (read, create, update, complete), sales (read, create),
 *                   dashboard, notifications — used by the mobile app too
 *  - Sales Manager: everything a salesperson has, plus team (read, view_all), leads (assign, merge,
 *                   reopen), targets, commissions (read, calculate), reports
 *  - Field work:    add field_visits (read, create) and field_location (share) for salespeople;
 *                   field_visits (read, review, set_site) and field_location (view) for managers
 */
export interface ResourceDefinition {
  resource: string;
  name: string;
  description: string;
  available_actions: readonly string[];
}

export const CRM_RESOURCE_CATALOG: readonly ResourceDefinition[] = [
  {
    resource: 'dashboard',
    name: 'CRM Dashboard',
    description: 'View the sales dashboard',
    available_actions: ['read'],
  },
  {
    resource: 'settings',
    name: 'CRM Settings',
    description:
      'Lead numbering, duplicate rules, reminder defaults and escalation timings',
    available_actions: ['read', 'update'],
  },
  {
    resource: 'branches',
    name: 'Branches',
    description: 'Manage branches used for branch-wise sales reports',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'team',
    name: 'Sales Team',
    description:
      'Salesperson profiles (branch, manager, commission plan). view_all widens data scope to the whole institute',
    available_actions: ['read', 'manage', 'view_all'],
  },
  {
    resource: 'targets',
    name: 'Sales Targets',
    description: 'Set monthly / yearly targets per salesperson',
    available_actions: ['read', 'manage'],
  },
  {
    resource: 'lead_sources',
    name: 'Lead Sources',
    description: 'Manage where leads come from (website, referral, walk-in…)',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'lead_categories',
    name: 'Lead Categories',
    description: 'Manage lead categories used to segment leads',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'pipeline_stages',
    name: 'Pipeline Stages',
    description: 'Configure the sales pipeline stages',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'leads',
    name: 'Leads',
    description:
      'Create, assign, move through the pipeline, convert, reopen, merge and import leads',
    available_actions: [
      'read',
      'create',
      'update',
      'delete',
      'assign',
      'convert',
      'reopen',
      'merge',
      'import',
    ],
  },
  {
    resource: 'contacts',
    name: 'Contacts',
    description: 'Contact people attached to leads and customers',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'customers',
    name: 'Customers',
    description: 'Customer records created on conversion or added directly',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'activities',
    name: 'Sales Activities',
    description:
      'Calls, meetings, visits, emails and notes logged against leads',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'tasks',
    name: 'Tasks & Follow-ups',
    description:
      'Follow-ups, reminders and meetings. assign gives tasks to others; complete closes them',
    available_actions: [
      'read',
      'create',
      'update',
      'delete',
      'assign',
      'complete',
    ],
  },
  {
    resource: 'sales',
    name: 'Sales & Revenue',
    description: 'Booked sales and the payments received against them',
    available_actions: ['read', 'create', 'update', 'cancel'],
  },
  {
    resource: 'commission_plans',
    name: 'Commission Plans',
    description: 'Define commission rules (flat or slab based)',
    available_actions: ['read', 'create', 'update', 'delete'],
  },
  {
    resource: 'commissions',
    name: 'Commissions',
    description:
      'Calculate monthly commission statements, approve and mark them paid',
    available_actions: ['read', 'calculate', 'approve', 'pay'],
  },
  {
    resource: 'reports',
    name: 'CRM Reports',
    description: 'Run sales reports and export them to Excel / PDF / CSV',
    available_actions: ['read', 'export'],
  },
  {
    resource: 'field_visits',
    name: 'Field Visits',
    description:
      'GPS check-in / check-out with photo proof. set_site saves a client location; review accepts or rejects visits',
    available_actions: ['read', 'create', 'review', 'set_site'],
  },
  {
    resource: 'field_location',
    name: 'Location Tracking',
    description:
      'share lets a salesperson go on duty and record their route; view shows the live map and routes of their team',
    available_actions: ['share', 'view'],
  },
  {
    resource: 'field_rules',
    name: 'Tracking Rules & Phone System',
    description:
      'Tracking hours, geofence and consent rules, removing saved locations, and the call webhook',
    available_actions: ['manage'],
  },
  {
    resource: 'notifications',
    name: 'Notifications',
    description: 'Reminders and escalation notices',
    available_actions: ['read'],
  },
];
