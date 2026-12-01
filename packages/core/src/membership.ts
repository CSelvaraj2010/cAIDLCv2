import { z } from "zod";

/**
 * Space roles, as the sample names them (slice 40): Owner and Member. A space may have several Owners; the Admin role
 * of earlier slices became Owner. Platform operators and tenant admins are separate (ADR 0010).
 */
export const roles = ["Owner", "Member"] as const;

export const roleSchema = z.enum(roles);

export type Role = z.infer<typeof roleSchema>;

/** What a member can do on a space. */
export const spaceActions = [
  "read",
  "post",
  "answer",
  "start-intent",
  "invite",
  "edit-settings",
  "redact",
  // Slice 38, as the sample: a space's Owners delete an intent that is not running, and the space itself.
  "delete-intent",
  "delete-space",
] as const;

export type SpaceAction = (typeof spaceActions)[number];

const allowed: Record<Role, readonly SpaceAction[]> = {
  Owner: spaceActions,
  // Members compose, start, answer and discuss; they do not redact, invite, change settings, or delete.
  Member: ["read", "post", "answer", "start-intent"],
};

export function roleAllows(role: Role, action: SpaceAction): boolean {
  return allowed[role].includes(action);
}

/** Who may give which role: an Owner gives either; a Member gives none. */
export function canGrant(granter: Role, _role: Role): boolean {
  return granter === "Owner";
}

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email()
  .max(320);

/** A signed-in person. The id is the identity provider's user id (WorkOS). */
export const personSchema = z.object({
  id: z.string().min(1).max(200),
  email: emailSchema,
  name: z.string().max(200).nullable(),
  platformAdmin: z.boolean(),
});

export type Person = z.infer<typeof personSchema>;

export const memberStatuses = ["INVITED", "ACTIVE"] as const;

/**
 * Business roles (slice 40, as the sample): what a member does in this space. A member may hold several. They
 * describe responsibilities only: they never grant access, and gates and runs do not check them yet.
 */
export const businessRoles = [
  "Product Owner / Product Manager",
  "Business Analyst",
  "Architect",
  "UX/UI Designer",
  "Developer",
  "QA / Tester",
  "Security / Compliance",
  "Operations / DevOps",
  "Delivery Manager",
] as const;

export const businessRoleSchema = z.enum(businessRoles);

export type BusinessRole = z.infer<typeof businessRoleSchema>;

export const memberSchema = z.object({
  spaceId: z.string().uuid(),
  email: emailSchema,
  personId: z.string().min(1).nullable(),
  role: roleSchema,
  businessRoles: z.array(businessRoleSchema).default([]),
  status: z.enum(memberStatuses),
  invitedBy: z.string().min(1).nullable(),
});

export type Member = z.infer<typeof memberSchema>;

export interface MembershipStore {
  migrate(): Promise<void>;
  /**
   * Records a sign-in. Invites for that email become active members, and the bootstrap email
   * becomes platform admin and Owner of the given space. Returns the person.
   */
  signIn(input: { id: string; email: string; name: string | null }, bootstrap?: { email: string; spaceId: string }): Promise<Person>;
  person(id: string): Promise<Person | undefined>;
  /** Invites an email to a space with a role. A repeat invite changes the role, never past the last Owner. */
  invite(input: { spaceId: string; email: string; role: Role; invitedBy: string }): Promise<Member>;
  /** The person's active role on a space, or undefined when they are not a member. */
  role(spaceId: string, personId: string): Promise<Role | undefined>;
  members(spaceId: string): Promise<Member[]>;
  /** Spaces the person is an active member of. */
  spacesOf(personId: string): Promise<{ spaceId: string; role: Role }[]>;
  /** Removes a member, with their business roles. A space keeps at least one active Owner. */
  remove(spaceId: string, email: string): Promise<void>;
  /** Changes a member's access (slice 40). Demoting the last active Owner is refused. */
  setRole?(spaceId: string, email: string, role: Role): Promise<Member>;
  /** Replaces a member's business roles (slice 40). */
  setBusinessRoles?(spaceId: string, email: string, roles: readonly BusinessRole[]): Promise<Member>;
  /** Everyone who has signed in, with their spaces; with a tenant, only its people and spaces (ADR 0010). */
  people(tenantId?: string): Promise<PersonOverview[]>;
  /** Grants or removes the install-wide operator flag (people.platform_admin). The install keeps at least one. */
  setPlatformAdmin(personId: string, on: boolean): Promise<Person>;
}

export type PersonOverview = Person & {
  lastSeenAt: string;
  spaces: { spaceId: string; spaceName: string; role: Role }[];
};
