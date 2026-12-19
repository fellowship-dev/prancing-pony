import type { InvitedWorkspace } from "./workspace-invitation.ts";

export function InvitedWorkspaceCard({ invitation }: { invitation: InvitedWorkspace }) {
  const { workspace, name, room } = invitation;
  const review = room ? "/workspaces/owner-review/room" : "/workspaces?" + new URLSearchParams({ workspace });
  return <section class="home-content" aria-label="Invited workspace">
    <p>Selected workspace <strong>{name}</strong></p>
    <p>Connect your agent to The Prancing Pony first, then choose the connection to review {name} access.</p>
    <p><a href={review}>Review {name} access</a></p>
    {room && <p><a href="/workspaces/owner-review/room/return">Back to #{room}</a></p>}
  </section>;
}
