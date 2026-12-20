-- Tickets, messages and audit events.
-- Generated with `prisma migrate diff`, then edited by hand so existing data survives:
-- columns are renamed instead of dropped and re-added, NULL categories are filled
-- before NOT NULL, and CHECK constraints and a no-delete trigger are added (Prisma
-- can't express these). The Better Auth tables (users, sessions, accounts,
-- verifications) are not altered.

-- CreateEnum
CREATE TYPE "MessageDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "AuditActorType" AS ENUM ('USER', 'SYSTEM');

-- ─── tickets ────────────────────────────────────────────────────────────────

ALTER TABLE "tickets" RENAME COLUMN "customerEmail" TO "requesterEmail";
ALTER TABLE "tickets" RENAME COLUMN "customerName" TO "requesterName";
ALTER INDEX "tickets_customerEmail_idx" RENAME TO "tickets_requesterEmail_idx";

UPDATE "tickets" SET "category" = 'GENERAL_QUESTION' WHERE "category" IS NULL;
ALTER TABLE "tickets"
ALTER COLUMN "category" SET DEFAULT 'GENERAL_QUESTION',
ALTER COLUMN "category" SET NOT NULL,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "parentTicketId" INTEGER;

ALTER TABLE "tickets" ADD CONSTRAINT "tickets_version_positive" CHECK ("version" >= 1);
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_not_own_parent" CHECK ("parentTicketId" IS NULL OR "parentTicketId" <> "id");

-- CreateIndex
CREATE INDEX "tickets_parentTicketId_idx" ON "tickets"("parentTicketId");

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_parentTicketId_fkey" FOREIGN KEY ("parentTicketId") REFERENCES "tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tickets are never deleted (close them instead).
CREATE FUNCTION "prevent_ticket_delete"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Tickets cannot be deleted (ticket %). Close the ticket instead.', OLD."id"
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "tickets_no_delete" BEFORE DELETE ON "tickets"
FOR EACH ROW EXECUTE FUNCTION "prevent_ticket_delete"();

-- ─── messages ───────────────────────────────────────────────────────────────

-- Was ON DELETE CASCADE; tickets are never deleted, so refuse instead.
ALTER TABLE "messages" DROP CONSTRAINT "messages_ticketId_fkey";
ALTER TABLE "messages" ADD CONSTRAINT "messages_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX "messages_emailMessageId_key";
ALTER TABLE "messages" RENAME COLUMN "emailMessageId" TO "externalMessageId";
-- Existing messages (none in dev) were all inbound customer emails; new rows must set it.
ALTER TABLE "messages"
ADD COLUMN     "direction" "MessageDirection" NOT NULL DEFAULT 'INBOUND',
ADD COLUMN     "provider" TEXT;
ALTER TABLE "messages" ALTER COLUMN "direction" DROP DEFAULT;

-- Inbound messages always come from a provider webhook with an id; outbound messages
-- get theirs once sent. NULLs don't collide in the unique index below.
ALTER TABLE "messages" ADD CONSTRAINT "messages_inbound_has_external_id"
CHECK ("direction" <> 'INBOUND' OR ("provider" IS NOT NULL AND "externalMessageId" IS NOT NULL));

-- CreateIndex
CREATE UNIQUE INDEX "messages_provider_externalMessageId_key" ON "messages"("provider", "externalMessageId");

-- CreateIndex
CREATE INDEX "messages_authorId_idx" ON "messages"("authorId");

-- ─── audit_events ───────────────────────────────────────────────────────────

-- CreateTable
CREATE TABLE "audit_events" (
    "id" SERIAL NOT NULL,
    "action" TEXT NOT NULL,
    "ticketId" INTEGER NOT NULL,
    "actorType" "AuditActorType" NOT NULL,
    "actorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id"),
    -- SYSTEM events have no user. USER events may lose theirs if the user is deleted (SET NULL).
    CONSTRAINT "audit_events_system_has_no_user" CHECK ("actorType" <> 'SYSTEM' OR "actorUserId" IS NULL)
);

-- CreateIndex
CREATE INDEX "audit_events_ticketId_createdAt_idx" ON "audit_events"("ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_events_actorUserId_idx" ON "audit_events"("actorUserId");

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
