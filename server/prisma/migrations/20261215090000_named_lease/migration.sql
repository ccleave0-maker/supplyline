-- CreateTable
CREATE TABLE "NamedLease" (
    "key" TEXT NOT NULL,
    "holder" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NamedLease_pkey" PRIMARY KEY ("key")
);
