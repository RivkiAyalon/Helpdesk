-- Draft replies and the outbox for outbound email.
-- Generated with `prisma migrate diff` (purely additive: new enums, tables, indexes and FKs),
-- plus CHECK constraints at the end, which Prisma cannot express.

-- CreateEnum
CREATE TYPE "DraftStatus" AS ENUM ('DRAFT', 'APPROVED');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "drafts" (
    "id" SERIAL NOT NULL,
    "ticketId" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "status" "DraftStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "authorId" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "messageId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox" (
    "id" SERIAL NOT NULL,
    "messageId" INTEGER NOT NULL,
    "ticketId" INTEGER NOT NULL,
    "toEmail" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "actionId" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "drafts_messageId_key" ON "drafts"("messageId");

-- CreateIndex
CREATE INDEX "drafts_ticketId_createdAt_idx" ON "drafts"("ticketId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_messageId_key" ON "outbox"("messageId");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_actionId_key" ON "outbox"("actionId");

-- CreateIndex
CREATE INDEX "outbox_status_createdAt_idx" ON "outbox"("status", "createdAt");

-- CreateIndex
CREATE INDEX "outbox_ticketId_idx" ON "outbox"("ticketId");

-- AddForeignKey
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "messages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "messages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─── Rules Prisma can't express ─────────────────────────────────────────────

-- A draft has a message, an approver time and an approved status together, or none of them.
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_approved_consistent" CHECK (
  ("status" = 'APPROVED' AND "messageId" IS NOT NULL AND "approvedAt" IS NOT NULL)
  OR ("status" = 'DRAFT' AND "messageId" IS NULL AND "approvedAt" IS NULL AND "approvedById" IS NULL)
);
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_body_not_blank" CHECK (length(btrim("body")) > 0);
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_version_positive" CHECK ("version" >= 1);

ALTER TABLE "outbox" ADD CONSTRAINT "outbox_attempts_not_negative" CHECK ("attempts" >= 0);
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_sent_has_time" CHECK ("status" <> 'SENT' OR "sentAt" IS NOT NULL);
