-- Outbox worker: SENDING and UNKNOWN states, claim/lease columns, retry backoff, provider name.
-- Additive. PostgreSQL 17 (compose.yaml) allows several ADD VALUE in one migration. The new
-- values are not used here (they can't be used in the same transaction that adds them).

ALTER TYPE "OutboxStatus" ADD VALUE 'SENDING';
ALTER TYPE "OutboxStatus" ADD VALUE 'UNKNOWN';

-- DropIndex
DROP INDEX "outbox_status_createdAt_idx";

-- AlterTable
ALTER TABLE "outbox" ADD COLUMN     "claimedAt" TIMESTAMP(3),
ADD COLUMN     "claimedBy" TEXT,
ADD COLUMN     "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "provider" TEXT;

-- CreateIndex
CREATE INDEX "outbox_status_nextAttemptAt_idx" ON "outbox"("status", "nextAttemptAt");

