import { z } from "zod";
import { emailSchema } from "./membership.js";

/**
 * Tenants (ADR 0010). A tenant is a customer organization: it owns its spaces, its tenant admins, its settings,
 * and its keys. One `default` tenant holds what existed before tenants.
 */
export const DEFAULT_TENANT_SLUG = "default";

export const tenantSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and dashes")
  .max(40);

export const tenantSchema = z.object({
  id: z.string().uuid(),
  slug: tenantSlugSchema,
  name: z.string().min(1).max(80),
  /** The WorkOS organization its people sign in through, when it has one. */
  workosOrgId: z.string().nullable(),
});

export type Tenant = z.infer<typeof tenantSchema>;

export const tenantCreateSchema = z.object({
  name: z.string().trim().min(1, "Name the tenant").max(80),
  slug: tenantSlugSchema,
  firstAdmin: emailSchema,
  workosOrgId: z
    .string()
    .trim()
    .regex(/^org_[A-Za-z0-9]+$/, "A WorkOS organization id starts with org_")
    .nullable()
    .default(null),
});

export type TenantCreate = z.input<typeof tenantCreateSchema>;

export type TenantAdmin = { email: string; personId: string | null; name: string | null; addedBy: string | null };

export interface TenantStore {
  migrate(): Promise<void>;
  ensureDefault(): Promise<Tenant>;
  get(id: string): Promise<Tenant | undefined>;
  list(): Promise<(Tenant & { spaces: number; admins: number })[]>;
  /** Creates a tenant with its first admin and its first space, Main. */
  create(input: TenantCreate, by: string): Promise<{ tenant: Tenant; spaceId: string }>;
  /** The tenant a space belongs to. */
  ofSpace(spaceId: string): Promise<Tenant | undefined>;
  admins(tenantId: string): Promise<TenantAdmin[]>;
  addAdmin(tenantId: string, email: string, by: string): Promise<void>;
  /** A tenant keeps at least one admin. */
  removeAdmin(tenantId: string, email: string): Promise<void>;
  /** The tenants a person administers, by their sign-in email. */
  administeredBy(email: string): Promise<string[]>;
  /** Deletes a tenant that has no runs, and everything it owns (slice 37). The default tenant stays. */
  remove?(tenantId: string): Promise<{ spaces: number }>;
}
