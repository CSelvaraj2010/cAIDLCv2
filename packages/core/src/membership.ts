import { z } from "zod";

/** Space roles, as the sample names them. Platform admin is a separate flag on the person. */
export const roles = ["Owner", "Admin", "Member"] as const;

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
  // Slice 38, as the sample: a space's Owners and Admins delete an intent that is not running; only an Owner
  // deletes the space itself, with everything in it.
  "delete-intent",
  "delete-space",
] as const;

export type SpaceAction = (typeof spaceActions)[number];

const allowed: Record<Role, readonly SpaceAction[]> = {
  Owner: spaceActions,
  Admin: spaceActions.filter((action) => action !== "delete-space"),
  // Members edit and post but do not redact, invite, or change settings.
  Member: ["read", "post", "answer", "start-intent"],
};

export function roleAllows(role: Role, action: SpaceAction): boolean {
  return allowed[role].includes(action);
}

/** Who may give which role. An Admin cannot create an Owner. */
export function canGrant(granter: Role, role: Role): boolean {
  if (granter === "Owner") return true;
  if (granter === "Admin") return role !== "Owner";
  return false;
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

export const memberSchema = z.object({
  spaceId: z.string().uuid(),
  email: emailSchema,
  personId: z.string().min(1).nullable(),
  role: roleSchema,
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
  /** Invites an email to a space with a role. A repeat invite changes the role. */
  invite(input: { spaceId: string; email: string; role: Role; invitedBy: string }): Promise<Member>;
  /** The person's active role on a space, or undefined when they are not a member. */
  role(spaceId: string, personId: string): Promise<Role | undefined>;
  members(spaceId: string): Promise<Member[]>;
  /** Spaces the person is an active member of. */
  spacesOf(personId: string): Promise<{ spaceId: string; role: Role }[]>;
  remove(spaceId: string, email: string): Promise<void>;
  /** Everyone who has signed in, with their spaces; with a tenant, only its people and spaces (ADR 0010). */
  people(tenantId?: string): Promise<PersonOverview[]>;
  /** Grants or removes the install-wide operator flag (people.platform_admin). The install keeps at least one. */
  setPlatformAdmin(personId: string, on: boolean): Promise<Person>;
}

export type PersonOverview = Person & {
  lastSeenAt: string;
  spaces: { spaceId: string; spaceName: string; role: Role }[];
};
