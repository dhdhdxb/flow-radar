import {
  getIdentity,
  requireIdentity,
  type VerifiedIdentity,
} from "../../cursor/identity";

export async function requireOwner(request: Request): Promise<VerifiedIdentity | Response> {
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  if (!isAppOwner(identity)) {
    return Response.json(
      { error: "仅所有者可操作" },
      { status: 403, headers: { "cache-control": "private, no-store" } },
    );
  }
  return identity;
}

export async function viewerIsOwner(request: Request): Promise<boolean> {
  const identity = await getIdentity(request);
  return identity.verified && isAppOwner(identity);
}

export function isAppOwner(identity: VerifiedIdentity): boolean {
  const configured = Number(process.env.OWNER_USER_ID || "");
  const ownerId = Number.isFinite(configured) && configured > 0 ? configured : 0;
  if (identity.kind === "key") {
    return ownerId > 0 && identity.ownerUserId === ownerId;
  }
  if (identity.kind !== "person") return false;
  if (ownerId > 0) return identity.userId === ownerId;
  return (process.env.CURSOR_APP_ID || "").trim() === "";
}
