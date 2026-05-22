const { z } = require('zod');

const validate = (schema) => (req, res, next) => {
  try {
    const parsed = schema.parse(req.body);
    req.body = parsed;
    next();
  } catch (err) {
    res.status(400).json({ error: 'Validation failed', details: err.errors || err.message });
  }
};

const schemas = {
  signup: z.object({
    email: z.string().email().toLowerCase(),
    password: z.string().min(8).max(200),
    fullName: z.string().max(120).optional().or(z.literal('')).transform(v => v || undefined),
    orgName: z.string().max(120).optional().or(z.literal('')).transform(v => v || undefined),
  }),
  login: z.object({
    email: z.string().email().toLowerCase(),
    password: z.string().min(1),
  }),
  forgotPassword: z.object({
    email: z.string().email().toLowerCase(),
  }),
  resetPassword: z.object({
    token: z.string(),
    password: z.string().min(8).max(200),
  }),
  createSite: z.object({
    name: z.string().min(1).max(120),
    url: z.string().url(),
  }),
  updateSite: z.object({
    name: z.string().min(1).max(120).optional(),
    url: z.string().url().optional(),
    active: z.boolean().optional(),
  }),
  widgetConfig: z.object({
    position: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right', 'middle-left', 'middle-right']).optional(),
    primary_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    icon_size: z.enum(['small', 'medium', 'large']).optional(),
    language: z.string().min(2).max(5).optional(),
    enabled_features: z.array(z.string()).optional(),
    show_on_mobile: z.boolean().optional(),
    custom_css: z.string().max(20000).optional(),
    hide_from_bots: z.boolean().optional(),
    statement_url: z.string().url().optional().or(z.literal('')),
    ai_fixes_enabled: z.boolean().optional(),
  }),
  startScan: z.object({
    siteId: z.string().uuid(),
    maxPages: z.number().int().min(1).max(50).optional(),
    wcagLevel: z.enum(['A', 'AA', 'AAA']).optional(),
  }),
  altText: z.object({
    imageUrl: z.string().url(),
    context: z.string().max(500).optional(),
  }),
  inviteMember: z.object({
    email: z.string().email().toLowerCase(),
    role: z.enum(['owner', 'admin', 'member']).default('member'),
  }),
  statement: z.object({
    company_name: z.string().min(1),
    company_email: z.string().email(),
    company_phone: z.string().optional(),
    company_address: z.string().optional(),
    conformance_level: z.enum(['A', 'AA', 'AAA']).default('AA'),
    standards: z.array(z.string()).optional(),
    site_id: z.string().uuid().optional(),
  }),
};

module.exports = { z, validate, schemas };
