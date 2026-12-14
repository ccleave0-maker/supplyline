-- Additive only: one new column with a default, and one new table.
-- Voice memory: each person's own words for voice ("when I say X I mean Y"), learned from their
-- corrections or taught on "My voice words". Words only, never audio.
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "voiceMemoryLearn" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "VoiceMemory" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "heard" VARCHAR(200) NOT NULL,
    "meant" VARCHAR(300) NOT NULL,
    "field" VARCHAR(40) NOT NULL,
    "uses" INTEGER NOT NULL DEFAULT 1,
    "source" VARCHAR(20) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoiceMemory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VoiceMemory_userId_lastUsedAt_idx" ON "VoiceMemory"("userId", "lastUsedAt");

-- CreateIndex
CREATE INDEX "VoiceMemory_organizationId_idx" ON "VoiceMemory"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "VoiceMemory_userId_heard_field_key" ON "VoiceMemory"("userId", "heard", "field");

-- AddForeignKey
ALTER TABLE "VoiceMemory" ADD CONSTRAINT "VoiceMemory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

