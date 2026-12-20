-- Knowledge base: stable keys (e.g. KB-LOGIN-01), versions and keywords for retrieval.
-- The table was empty and unused when this was written, so a required key is safe.

-- AlterTable
ALTER TABLE "knowledge_base_articles" ADD COLUMN     "key" TEXT NOT NULL,
ADD COLUMN     "keywords" TEXT[],
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_base_articles_key_key" ON "knowledge_base_articles"("key");


-- Keys look like KB-LOGIN-01; versions start at 1.
ALTER TABLE "knowledge_base_articles" ADD CONSTRAINT "kb_key_format" CHECK ("key" ~ '^KB-[A-Z0-9]+-[0-9]{2,}$');
ALTER TABLE "knowledge_base_articles" ADD CONSTRAINT "kb_version_positive" CHECK ("version" >= 1);
