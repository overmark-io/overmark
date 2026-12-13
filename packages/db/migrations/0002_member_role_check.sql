-- Hand-written (review L9, design deviation D10): member.role holds only 'owner' or 'admin'.
-- The generated Better Auth schema defaults it to 'member' and cannot carry a check, so the
-- constraint lives here, beside the two indexes in 0001. Not in the Drizzle snapshot, so
-- drizzle-kit never proposes to drop it. The default stays (any insert must name the role).
ALTER TABLE "member" ADD CONSTRAINT "member_role_check" CHECK ("member"."role" in ('owner', 'admin'));
