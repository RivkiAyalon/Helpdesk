-- Optional details for audit events, e.g. {"from":"OPEN","to":"RESOLVED"}. Additive: existing rows get NULL.
-- AlterTable
ALTER TABLE "audit_events" ADD COLUMN     "details" JSONB;

